//! Discover installed Premiere binaries without a shell, registry writes or a
//! recursive drive search. Registry entries are only hints, not launch targets.
use std::{
    collections::{BTreeSet, HashSet},
    path::{Path, PathBuf},
};
use windows::{
    Win32::{
        Foundation::CloseHandle,
        Storage::FileSystem::{
            GetDriveTypeW, GetFileVersionInfoSizeW, GetFileVersionInfoW, GetLogicalDrives,
            VS_FIXEDFILEINFO, VerQueryValueW,
        },
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
                TH32CS_SNAPPROCESS,
            },
            Registry::{
                HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY,
                KEY_WOW64_64KEY, REG_SAM_FLAGS, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ, RegCloseKey,
                RegEnumKeyExW, RegGetValueW, RegOpenKeyExW,
            },
            Threading::{
                OpenProcess, PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION,
                QueryFullProcessImageNameW,
            },
        },
    },
    core::{HSTRING, PCWSTR, PWSTR, w},
};

const NAMES: [&str; 4] = [
    "Adobe Premiere Pro.exe",
    "Adobe Premiere.exe",
    "Adobe Premiere Pro (Beta).exe",
    "Adobe Premiere (Beta).exe",
];
fn premiere(name: &str) -> bool {
    NAMES.iter().any(|n| name.eq_ignore_ascii_case(n))
}

struct Key(HKEY);
impl Drop for Key {
    fn drop(&mut self) {
        unsafe {
            let _ = RegCloseKey(self.0);
        }
    }
}
impl Key {
    fn open(root: HKEY, name: &str, view: REG_SAM_FLAGS) -> Option<Self> {
        let mut key = HKEY::default();
        unsafe { RegOpenKeyExW(root, &HSTRING::from(name), None, KEY_READ | view, &mut key) }
            .ok()
            .ok()?;
        Some(Self(key))
    }
    fn read(&self, name: &str) -> Option<String> {
        let mut buf = vec![0u16; 32768];
        let mut size = (buf.len() * 2) as u32;
        unsafe {
            RegGetValueW(
                self.0,
                PCWSTR::null(),
                &HSTRING::from(name),
                RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ,
                None,
                Some(buf.as_mut_ptr().cast()),
                Some(&mut size),
            )
        }
        .ok()
        .ok()?;
        let value = String::from_utf16_lossy(&buf[..size as usize / 2])
            .trim_end_matches('\0')
            .trim()
            .trim_matches('"')
            .to_owned();
        (!value.is_empty()).then_some(value)
    }
    fn names(&self) -> impl Iterator<Item = String> + '_ {
        (0..).map_while(|index| {
            let mut buf = [0u16; 256];
            let mut len = buf.len() as u32;
            unsafe {
                RegEnumKeyExW(
                    self.0,
                    index,
                    Some(PWSTR(buf.as_mut_ptr())),
                    &mut len,
                    None,
                    None,
                    None,
                    None,
                )
            }
            .ok()
            .ok()?;
            String::from_utf16(&buf[..len as usize]).ok()
        })
    }
}

fn folders(root: HKEY, view: REG_SAM_FLAGS, dirs: &mut BTreeSet<PathBuf>) {
    for name in NAMES {
        let key = format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{name}");
        if let Some(p) = Key::open(root, &key, view).and_then(|k| k.read("")) {
            if let Some(dir) = Path::new(&p).parent() {
                dirs.insert(dir.to_owned());
            }
        }
    }
    if let Some(key) = Key::open(root, r"SOFTWARE\Adobe\Premiere Pro", view) {
        for name in key.names() {
            let Some(sub) = Key::open(key.0, &name, view) else {
                continue;
            };
            for field in ["PluginInstallPath", "SequencePresetsPath"] {
                if let Some(value) = sub.read(field) {
                    if let Some(dir) = Path::new(&value).ancestors().nth(2) {
                        dirs.insert(dir.to_owned());
                    }
                }
            }
        }
    }
    if let Some(key) = Key::open(
        root,
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
        view,
    ) {
        for name in key.names().filter(|n| n.starts_with("PPRO_")) {
            let Some(sub) = Key::open(key.0, &name, view) else {
                continue;
            };
            if let Some(loc) = sub.read("InstallLocation") {
                let dir = PathBuf::from(loc);
                if let Some(display) = sub
                    .read("DisplayName")
                    .filter(|n| n.starts_with("Adobe Premiere") && !n.contains(['\\', '/']))
                {
                    dirs.insert(dir.join(display));
                }
                dirs.insert(dir);
            }
        }
    }
}

fn local(path: &Path) -> bool {
    let Some(drive) = path.to_str().and_then(|s| s.get(..3)) else {
        return false;
    };
    path.is_absolute()
        && drive.as_bytes()[1] == b':'
        && unsafe { GetDriveTypeW(&HSTRING::from(drive)) } == 3
}

pub(super) fn candidates() -> Vec<PathBuf> {
    let mut dirs = BTreeSet::new();
    for root in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
            folders(root, view, &mut dirs);
        }
    }
    let mask = unsafe { GetLogicalDrives() };
    for i in 0..26 {
        if mask & (1 << i) == 0 {
            continue;
        }
        let root = PathBuf::from(format!("{}:\\", (b'A' + i) as char));
        if !local(&root) {
            continue;
        }
        for base in [
            r"Program Files\Adobe",
            r"Program Files (x86)\Adobe",
            r"Adobe",
        ] {
            if let Ok(entries) = std::fs::read_dir(root.join(base)) {
                dirs.extend(
                    entries
                        .flatten()
                        .filter(|e| {
                            e.file_name()
                                .to_string_lossy()
                                .starts_with("Adobe Premiere")
                        })
                        .map(|e| e.path()),
                );
            }
        }
    }
    dirs.into_iter()
        .filter(|d| local(d) && d.is_dir())
        .flat_map(|d| NAMES.map(|name| d.join(name)))
        .collect()
}

// Do not confuse a running 2024 copy with an installed 2025 copy of the same executable.
pub(super) fn running() -> HashSet<PathBuf> {
    let mut paths = HashSet::new();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return paths;
        };
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut next = Process32FirstW(snapshot, &mut entry);
        while next.is_ok() {
            let name = String::from_utf16_lossy(&entry.szExeFile);
            if premiere(name.trim_end_matches('\0')) {
                if let Ok(process) = OpenProcess(
                    PROCESS_QUERY_LIMITED_INFORMATION,
                    false,
                    entry.th32ProcessID,
                ) {
                    let mut buf = vec![0u16; 32768];
                    let mut len = buf.len() as u32;
                    if QueryFullProcessImageNameW(
                        process,
                        PROCESS_NAME_FORMAT(0),
                        PWSTR(buf.as_mut_ptr()),
                        &mut len,
                    )
                    .is_ok()
                    {
                        paths.insert(PathBuf::from(String::from_utf16_lossy(
                            &buf[..len as usize],
                        )));
                    }
                    let _ = CloseHandle(process);
                }
            }
            next = Process32NextW(snapshot, &mut entry);
        }
        let _ = CloseHandle(snapshot);
    }
    paths
}

// Read the product's actual version and name from the executable, not from a
// possibly stale uninstall entry. Only Premiere binaries qualify for launch.
pub(super) fn identify(path: &Path) -> Option<(String, [u32; 3])> {
    if !premiere(path.file_name()?.to_str()?) || !path.is_file() || !local(path) {
        return None;
    }
    let name = HSTRING::from(path.to_str()?);
    unsafe {
        let size = GetFileVersionInfoSizeW(&name, None);
        if !(1..=4_194_304).contains(&size) {
            return None;
        }
        let mut data = vec![0u32; size.div_ceil(4) as usize];
        let block = data.as_mut_ptr().cast();
        GetFileVersionInfoW(&name, None, size, block).ok()?;
        let mut ptr = std::ptr::null_mut();
        let mut len = 0;
        if !VerQueryValueW(block, w!("\\"), &mut ptr, &mut len).as_bool()
            || len < std::mem::size_of::<VS_FIXEDFILEINFO>() as u32
        {
            return None;
        }
        let info = ptr.cast::<VS_FIXEDFILEINFO>().read_unaligned();
        let version = [
            info.dwProductVersionMS >> 16,
            info.dwProductVersionMS & 65535,
            info.dwProductVersionLS >> 16,
        ];
        if !VerQueryValueW(block, w!("\\VarFileInfo\\Translation"), &mut ptr, &mut len).as_bool()
            || len < 4
        {
            return None;
        }
        let lang = ptr.cast::<u16>().read_unaligned();
        let code = ptr.cast::<u16>().add(1).read_unaligned();
        let field = |key: &str| -> Option<String> {
            let mut value = std::ptr::null_mut();
            let mut n = 0;
            let sub = HSTRING::from(format!(r"\StringFileInfo\{lang:04x}{code:04x}\{key}"));
            if !VerQueryValueW(block, &sub, &mut value, &mut n).as_bool() || n < 2 || n > 512 {
                return None;
            }
            String::from_utf16(std::slice::from_raw_parts(value.cast(), n as usize - 1)).ok()
        };
        let product = field("ProductName")?;
        (product.starts_with("Adobe Premiere") && field("CompanyName")?.starts_with("Adobe"))
            .then_some((product, version))
    }
}
