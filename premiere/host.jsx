// Premiere CEP / ExtendScript. All paths come from the selected local package.
// Never evaluate an exported file as JavaScript, or save an unrelated project.
var PlyMotionHost = (function () {
    var project, target, destination, root, fps, sequences, notices, template, captions, textMode;
    function fail(msg) { throw new Error(msg); }
    function pathOf(path) { return new File(path).fsName; }
    function guard() {
        if (!project || !app.project || !app.project.path || pathOf(app.project.path) !== target ||
            pathOf(project.path) !== target) fail("The destination project is no longer active");
    }
    function time(s) { var t = new Time(); t.seconds = s; return t; }
    function begin(o) {
        root=o.folder; fps=o.fps; notices=[]; sequences={}; captions={};
        var file = new File(root + "/PlyMotion.prproj"), xml = new File(root + "/Timeline.xml");
        destination = file.fsName;
        if (file.exists) fail("PlyMotion.prproj already exists");
        // A failed import must not leave a blank .prproj at the final path.
        // Keep failed working copies for recovery and allow a clean retry.
        var working = new File(root + "/PlyMotion-WIP-" + (new Date()).getTime() + ".prproj");
        if (working.exists) fail("Working file already exists");
        target = working.fsName;
        if (!xml.exists || !new File(root + "/PlyMotion.json").exists) fail("Missing project package");
        textMode = o.textMode || "panel";
        template = textMode==="mogrt" ? o.template : "";
        if (!app.newProject(target)) fail("Premiere could not create a project");
        project=app.project; guard();
        if (!project.importFiles([xml.fsName], true, project.rootItem, false)) fail("Timeline.xml import failed");
        for (var i=0; i<project.sequences.numSequences; i++) {
            var seq=project.sequences[i]; sequences[seq.name]=seq;
        }
        if (!sequences[o.main]) fail("Premiere did not create the master sequence");
    }
    function find(collection, re, fallback) {
        if (!collection) return null;
        for (var i=0; i<collection.numItems; i++) {
            var item=collection[i];
            if (re.test(String(item.matchName || "") + "|" + item.displayName)) return item;
        }
        return fallback === undefined ? null : collection[fallback];
    }
    function set(prop, clip, keys, value, title) {
        if (!prop) fail("Missing " + title + " on " + clip.name);
        var first=value(keys[0]), same=true, i;
        for (i=1;i<keys.length;i++) if (String(value(keys[i])) !== String(first)) {same=false; break;}
        if (same) {
            if (prop.isTimeVarying && prop.isTimeVarying()) prop.setTimeVarying(false);
            var result=prop.setValue(first, false);
            if (result===false || (typeof result==="number" && result!==0)) fail("Cannot set " + title);
            return;
        }
        if (prop.areKeyframesSupported && !prop.areKeyframesSupported()) fail(title + " cannot be animated");
        prop.setTimeVarying(true);
        for (i=0;i<keys.length;i++) {
            var t=time(clip.inPoint.seconds+keys[i][0]/fps);
            prop.addKey(t);
            var written=prop.setValueAtKey(t,value(keys[i]),false);
            if (written===false || (typeof written==="number" && written!==0)) fail("Keyframe rejected: " + title);
            if (prop.setInterpolationTypeAtKey) prop.setInterpolationTypeAtKey(t,0,false);
        }
    }
    function motion(clip, a) {
        var m=find(clip.components,/AE\.ADBE Motion|^ADBE Motion|\|(Motion|运动|運動|モーション|동작)$/i);
        var opacity=find(clip.components,/ADBE Opacity|\|(Opacity|不透明度|불투명도)$/i);
        if (!m || !opacity) fail("Missing Motion or Opacity on " + a.name);
        var props=m.properties;
        set(find(props,/\|(Position|位置|위치)$/i,0),clip,a.keys,function(k){return [k[1]/a.width,k[2]/a.height];},"Position");
        set(find(props,/\|(Scale|缩放|縮放|スケール|비율 조정)$/i,1),clip,a.keys,function(k){return k[3];},"Scale");
        set(find(props,/\|(Rotation|旋转|旋轉|回転|회전)$/i,4),clip,a.keys,function(k){return k[4];},"Rotation");
        set(find(opacity.properties,/\|(Opacity|不透明度|불투명도)$/i,0),clip,a.keys,function(k){return k[5];},"Opacity");
    }
    function audio(clip,a) {
        if (a.keys.length===1 && a.keys[0][1]===1) return;
        var v=find(clip.components,/ADBE Volume|\|(Volume|音量|ボリューム|볼륨)$/i);
        if (!v) fail("Missing Volume on " + a.name);
        var level=find(v.properties,/\|(Level|音量级别|级别|音量等級|レベル|레벨)$/i,1);
        if (!level) fail("Missing Level on " + a.name);
        var unity=Number(level.getValue());
        set(level,clip,a.keys,function(k){return unity*k[1];},"Audio level");
    }
    function quote(str) {
        return '"'+str.replace(/[\x00-\x1f\\"]/g,function(c) {
            return "\\u"+("0000"+c.charCodeAt(0).toString(16)).slice(-4);
        })+'"';
    }
    function titleValue(original, text) {
        // AE templates expose either plain source text or a styled text payload.
        var pattern=/("textEditValue"\s*:\s*)"(?:\\.|[^"\\])*"/;
        if (pattern.test(original)) return original.replace(pattern,function(all,prefix){return prefix+quote(text);});
        if (/^\s*\{/.test(original)) return null;
        return text;
    }
    function graphic(seq,a) {
        if (!template || !new File(template).exists) return null;
        var g=null;
        try {
            project.openSequence(seq.sequenceID);
            g=seq.importMGT(template,time(a.start/fps).ticks,a.track,0);
            if (!g) return null;
            var m=g.getMGTComponent(), changed=false;
            if (m) {
                for (var i=0;i<m.properties.numItems;i++) {
                    var prop=m.properties[i], initial=prop.getValue();
                    if (typeof initial!=="string") continue;
                    var v=titleValue(initial,a.text.value);
                    if (v===null) continue;
                    prop.setValue(v,true);
                    var actual=prop.getValue();
                    if (actual===v || (actual!==initial && actual.indexOf("textEditValue")!==-1)) {changed=true;break;}
                }
                if (changed) {
                    var font=find(m.properties,/\|(Font Size|字号|字號|PlyMotion Size)$/i);
                    if (font) font.setValue(a.text.size,true);
                    var fill=find(m.properties,/\|(Fill Color|填充颜色|填色|PlyMotion Color)$/i);
                    if (fill && /^#[0-9a-f]{6}$/i.test(a.text.color)) {
                        var rgb=parseInt(a.text.color.substr(1),16);
                        fill.setColorValue(255,rgb>>16,(rgb>>8)&255,rgb&255,true);
                    }
                    g.end=time(a.end/fps);
                    if (Math.abs(g.end.seconds-a.end/fps)<0.5/fps) return g;
                }
            }
        } catch (e) {}
        if (g) { try { g.remove(false,false); } catch (e) {} }
        return null;
    }
    function apply(actions) {
        guard();
        for (var i=0;i<actions.length;i++) {
            var a=actions[i], seq=sequences[a.seq];
            if (!seq) fail("Missing nested sequence " + a.seq);
            var tracks=a.audio?seq.audioTracks:seq.videoTracks;
            var index=a.audio && tracks.numTracks===a.audioCount*2 ? a.track*2 : a.track;
            var track=tracks[index];
            if (!track) fail("Missing track " + a.trackName + " in " + seq.name);
            try { track.name=a.trackName; } catch (e) {}
            var clip=track.clips[a.clip];
            if (a.nest) {
                var child=sequences[a.nest];
                if (!child) fail("Missing sequence " + a.nest);
                // Some XML importers leave a gap instead of the nested sequence.
                // These tracks are reserved for one full-duration camera or layer.
                if (!clip || !clip.projectItem || clip.projectItem.nodeId!==child.projectItem.nodeId) {
                    track.overwriteClip(child.projectItem,"0");
                    clip=track.clips[0];
                    if (!clip || !clip.projectItem || clip.projectItem.nodeId!==child.projectItem.nodeId)
                        fail("Cannot nest " + a.nest);
                }
            }
            if (a.text && textMode!=="panel") {
                // Titles are placed on reserved lanes. Native captions remain
                // editable even on hosts without a scriptable title template.
                var title=graphic(seq,a);
                if (title) clip=title;
                else {
                    // A template can overwrite nearby placeholder clips. Never
                    // disable a different title just because its index shifted.
                    for (var j=0;j<track.clips.numItems;j++) {
                        var placeholder=track.clips[j];
                        if (Math.abs(placeholder.start.seconds-a.start/fps)<.5/fps &&
                            placeholder.projectItem && /\.png$/i.test(placeholder.projectItem.getMediaPath())) {
                            motion(placeholder,a);
                            placeholder.disabled=true;
                        }
                    }
                    if (!captions[a.track]) captions[a.track]=[];
                    captions[a.track].push(a);
                    continue;
                }
            }
            if (!clip || Math.abs(clip.start.seconds - a.start/fps)>.51/fps)
                fail("Clip layout differs from XML: " + seq.name + " / " + a.trackName);
            try { clip.name=a.name; } catch(e) {}
            if (a.audio) {
                audio(clip,a);
                if (tracks.numTracks===a.audioCount*2) audio(tracks[index+1].clips[a.clip],a);
            } else motion(clip,a);
        }
    }
    function stamp(frame) {
        var ms=Math.round(frame*1000/fps);
        function two(n) { return ("0"+n).slice(-2); }
        return two(Math.floor(ms/3600000))+":"+two(Math.floor(ms/60000)%60)+":"+two(Math.floor(ms/1000)%60)+","+("00"+ms%1000).slice(-3);
    }
    function subtitles(seq) {
        for (var key in captions) if (captions.hasOwnProperty(key)) {
            var lines=captions[key], file=new File(root+"/Media/Text/Caption-"+key+".srt");
            if (file.exists) file=new File(root+"/Media/Text/Caption-"+key+"-"+(new Date()).getTime()+".srt");
            if (file.exists) fail("Caption file already exists");
            file.encoding="UTF-8";
            if (!file.open("w")) fail("Cannot save captions");
            for (var i=0;i<lines.length;i++) {
                var a=lines[i];
                file.writeln(String(i+1)); file.writeln(stamp(a.start)+" --> "+stamp(a.end));
                file.writeln(a.text.value.replace(/\r?\n\s*\n/g,"\n")); file.writeln("");
            }
            file.close();
            if (!project.importFiles([file.fsName],true,project.rootItem,false)) fail("Cannot import captions");
            var item=project.rootItem.findItemsMatchingMediaPath(file.fsName,1);
            if (!item || !item.length || !seq.createCaptionTrack(item[0],0)) fail("Cannot create caption track");
            notices.push("Caption track / "+lines.length);
        }
    }
    function organize() {
        var leaves=[],bins={};
        function walk(item) {
            for (var i=0;item.children && i<item.children.numItems;i++) {
                var c=item.children[i];
                if (c.type===ProjectItemType.BIN) walk(c);
                else leaves.push(c);
            }
        }
        walk(project.rootItem);
        for (var i=0;i<leaves.length;i++) {
            var c=leaves[i],category="Sequences";
            if (!c.isSequence()) {
                var m=/[\\\/]Media[\\\/](\w+)[\\\/]/i.exec(c.getMediaPath());
                category=m?m[1]:"Graphics";
            }
            if (!bins[category]) bins[category]=project.rootItem.createBin(category);
            c.moveBin(bins[category]);
        }
    }
    function finish(o) {
        guard();
        var seq=sequences[o.main];
        project.openSequence(seq.sequenceID);
        subtitles(seq);
        try {organize();} catch(e){notices.push("Bin layout incomplete");}
        guard();
        if (new File(destination).exists) fail("PlyMotion.prproj already exists");
        var saved=project.saveAs(destination);
        if ((saved!==0 && saved!==true) || !app.project || pathOf(app.project.path)!==destination ||
            !new File(destination).exists) fail("Premiere could not save the project");
        var scratch=new File(target);
        if (scratch.exists && /^PlyMotion-WIP-\d+\.prproj$/.test(scratch.name)) {
            try { scratch.remove(); } catch(e) {}
        }
        target=destination;
        project=app.project;
        return notices.join(", ");
    }
    // Reading and relinking use the active selection even after a project
    // has been reopened. No script or media path is taken from a user label.
    function selected() {
        var seq=app.project && app.project.activeSequence, items=seq && seq.getSelection();
        if (!items || items.length!==1 || !items[0].projectItem) fail("Select one PlyMotion title");
        var clip=items[0], source=clip.projectItem.getMediaPath();
        if (!source || !/[\\\/]Media[\\\/]Text[\\\/]\d+(-\d+)?\.png$/i.test(source))
            fail("Select a PlyMotion text clip");
        var file=new File(source);
        if (!file.exists || !new File(file.parent.parent.parent.fsName+"/PlyMotion.json").exists)
            fail("Missing PlyMotion title package");
        return {clip:clip,file:file};
    }
    function replaceTitle(o) {
        var a=selected(), next=new File(o.next);
        if (pathOf(o.source)!==a.file.fsName || next.parent.fsName!==a.file.parent.fsName ||
            !/^\d+-\d+\.png$/i.test(next.name) || next.name.split("-")[0]!==a.file.name.split(/[.-]/)[0] || !next.exists)
            fail("Title selection changed");
        var item=a.clip.projectItem;
        if (item.canChangeMediaPath && !item.canChangeMediaPath()) fail("This title cannot be relinked");
        item.changeMediaPath(next.fsName,true);
        if (pathOf(item.getMediaPath())!==next.fsName) fail("Cannot update selected title");
        try { a.clip.name=String(o.name).slice(0,100); } catch(e) {}
    }
    return {run:function(method,payload) {
        try {
            if (method==="selected") return "ok:"+selected().file.fsName;
            if (method==="replace") replaceTitle(payload);
            else if (method==="begin") begin(payload);
            else if (method==="apply") apply(payload);
            else if (method==="finish") return "ok:"+finish(payload);
            else fail("Unknown action");
            return "ok:";
        } catch (err) {return "error:"+String(err.message||err);}
    }};
}());
