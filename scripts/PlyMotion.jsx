#target premierepro
// Run in Premiere Pro's ExtendScript host. No project data is evaluated.
(function () {
    var zh = /^zh/i.test($.locale);
    function notify(cn, en) { alert(zh ? cn : en, "PlyMotion"); }
    var script = new File($.fileName);
    var xml = new File(script.parent.fullName + "/PlyMotion.xml");
    if (!xml.exists) {
        xml = File.openDialog(zh ? "选择 PlyMotion.xml" : "Select PlyMotion.xml", "*.xml");
        if (!xml) return;
    }
    var target = new File(xml.parent.fullName + "/PlyMotion.prproj");
    if (target.exists) {
        notify("PlyMotion.prproj 已存在，未覆盖。", "PlyMotion.prproj already exists. Nothing was overwritten.");
        return;
    }
    if (!app.newProject(target.fsName)) {
        notify("Premiere Pro 未能创建工程。", "Premiere Pro could not create the project.");
        return;
    }
    var project = app.project;
    // Never import into, save or close another open project.
    if (!project || !project.path || new File(project.path).fsName !== target.fsName) {
        notify("未找到新工程。请手动导入 XML。", "The new project is not active. Import the XML manually.");
        return;
    }
    var count = project.sequences.numSequences;
    if (!project.importFiles([xml.fsName], false, project.rootItem, false) || project.sequences.numSequences <= count) {
        notify("未检测到导入的序列。请在新工程中检查 XML 导入结果。", "No imported sequence detected. Check the XML import in the new project.");
        return;
    }
    var result = project.save();
    if (result !== 0 && result !== true) {
        notify("请在 Premiere Pro 中手动保存新工程。", "Save the new project manually in Premiere Pro.");
    }
}());
