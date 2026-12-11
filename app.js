(function(){
  "use strict";

  /* ---------- state ---------- */
  var items=[];                 // {id,file,ext,base,name}
  var byId=new Map();
  var nextId=1;
  var busy=false;
  var cancelled=false;
  var shown=0;                  // rows currently rendered
  var PAGE=200;                 // rows rendered per page (keeps DOM small for thousands of files)
  var MAX_PART_BYTES=1024*1024*1024;      // soft cap per ZIP part (keeps each download manageable)
  var MAX_ENTRY_BYTES=4000000000;         // largest file a (non-ZIP64) ZIP entry can hold
  var MAX_PART_ENTRIES=60000;             // classic ZIP limit is 65535 entries
  var CHUNK=4*1024*1024;                  // read size when computing checksums
  var $=function(id){return document.getElementById(id)};

  var ADJ=["amber","brisk","calm","dusty","eager","fuzzy","gentle","hazel","ivory","jolly","keen","lunar","mellow","nimble","olive","plush","quiet","rusty","sunny","tidy","umber","vivid","wild","zesty"];
  var NOUN=["otter","falcon","maple","comet","pebble","lantern","meadow","harbor","cricket","willow","ember","tundra","orchid","canyon","sparrow","breeze","anchor","fern","glacier","marble","nectar","quartz","saddle","thistle"];

  /* ---------- helpers ---------- */
  var cryptoObj=window.crypto||window.msCrypto;
  function rnd(n){
    var a=new Uint32Array(1),lim=Math.floor(4294967296/n)*n;
    do{cryptoObj.getRandomValues(a)}while(a[0]>=lim);
    return a[0]%n;
  }
  function pick(s,n){var o="";for(var i=0;i<n;i++)o+=s.charAt(rnd(s.length));return o}
  function getLen(){
    var v=parseInt($("len").value,10);
    if(isNaN(v))v=10;
    return Math.min(32,Math.max(4,v));
  }
  function genBase(){
    var mode=$("mode").value,len=getLen();
    if(mode==="hex")return pick("0123456789abcdef",len);
    if(mode==="digits")return pick("0123456789",len);
    if(mode==="words")return ADJ[rnd(ADJ.length)]+"-"+NOUN[rnd(NOUN.length)]+"-"+pick("0123456789",3);
    return pick("abcdefghijklmnopqrstuvwxyz0123456789",len);
  }
  function clean(s){return String(s).replace(/[\\\/:*?"<>|\u0000-\u001f]/g,"").replace(/\s+/g," ").trim()}
  var TYPES={"image/png":".png","image/jpeg":".jpg","image/gif":".gif","image/webp":".webp","image/avif":".avif","image/heic":".heic","image/svg+xml":".svg","application/pdf":".pdf","text/plain":".txt","video/mp4":".mp4","audio/mpeg":".mp3","application/zip":".zip","application/msword":".doc","application/vnd.openxmlformats-officedocument.wordprocessingml.document":".docx","application/vnd.ms-excel":".xls","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":".xlsx","application/vnd.ms-powerpoint":".ppt","application/vnd.openxmlformats-officedocument.presentationml.presentation":".pptx","text/csv":".csv","application/json":".json","video/quicktime":".mov","video/webm":".webm","audio/wav":".wav","audio/mp4":".m4a","image/bmp":".bmp","image/tiff":".tif"};
  function splitExt(n,type){
    var s=n.replace(/\s*\(\d+\)\s*$/,"").replace(/\s+$/,"");
    var i=s.lastIndexOf(".");
    var e=i>0?s.slice(i):"";
    if(/^\.[A-Za-z0-9]{1,10}$/.test(e))return e;
    return TYPES[type]||"";
  }
  function fmt(b){
    if(b<1024)return b+" B";
    if(b<1048576)return (b/1024).toFixed(1)+" KB";
    if(b<1073741824)return (b/1048576).toFixed(1)+" MB";
    return (b/1073741824).toFixed(2)+" GB";
  }
  function plural(n){return n+(n===1?" file":" files")}
  function wait(ms){return new Promise(function(r){setTimeout(r,ms)})}
  function status(msg,err){var s=$("status");s.textContent=msg||"";s.className="status"+(err?" err":"")}
  function progress(p){
    var box=$("progress");
    if(p===null){box.hidden=true;$("bar").style.transform="scaleX(0)";return}
    box.hidden=false;
    $("bar").style.transform="scaleX("+Math.min(1,Math.max(0,p))+")";
  }
  // Throttle high-frequency UI updates (progress while hashing thousands of chunks).
  function throttle(fn,ms){
    var last=0;
    return function(force){
      var now=Date.now();
      if(force===true||now-last>=ms){last=now;fn.apply(null,arguments)}
    };
  }

  /* ---------- naming ---------- */
  function fullName(it){
    var prefix=clean($("prefix").value),keep=$("keepext").checked;
    return prefix+it.base+(keep?it.ext:"");
  }
  function applyNames(){
    items.forEach(function(it){it.name=fullName(it)});
  }
  // Give a unique random base to each item in `list`; `taken` holds bases already in use.
  function assignBases(list,taken){
    list.forEach(function(it){
      var base,tries=0;
      do{base=genBase();tries++}while(taken.has(base.toLowerCase())&&tries<200);
      if(taken.has(base.toLowerCase())){
        var n=2,root=base;
        while(taken.has((root+"-"+n).toLowerCase()))n++;
        base=root+"-"+n;
      }
      taken.add(base.toLowerCase());
      it.base=base;
    });
  }
  function rerollAll(){
    assignBases(items,new Set());
    applyNames();
  }

  /* ---------- UI ---------- */
  function syncControls(){
    var has=items.length>0;
    $("reroll").disabled=!has||busy;
    $("clear").disabled=!has||busy;
    $("zip").disabled=!has||busy;
    $("each").disabled=!has||busy;
    $("pick").disabled=busy;
    $("cancel").hidden=!busy;
    ["mode","prefix","zipname","keepext"].forEach(function(id){$(id).disabled=busy});
    $("len").disabled=busy||$("mode").value==="words";
  }
  function setBusy(v){
    busy=v;
    if(v)cancelled=false;
    $("list").classList.toggle("locked",v);
    syncControls();
  }

  function buildRow(it){
    var r=document.createElement("div");r.className="row";r.dataset.id=it.id;
    var c=document.createElement("span");c.className="chip";
    c.textContent=it.ext?it.ext.slice(1):"file";
    var n=document.createElement("div");n.className="names";
    var w=document.createElement("span");w.className="new";w.textContent=it.name;
    var o=document.createElement("span");o.className="old";o.textContent="Was: "+it.file.name;
    var m=document.createElement("span");m.className="meta";m.textContent=fmt(it.file.size);
    n.appendChild(w);n.appendChild(o);n.appendChild(m);
    var a=document.createElement("div");a.className="acts";
    var s=document.createElement("button");
    s.type="button";s.textContent="Save";s.dataset.act="save";s.setAttribute("aria-label","Save "+it.name);
    var x=document.createElement("button");
    x.type="button";x.textContent="Remove";x.dataset.act="remove";x.setAttribute("aria-label","Remove "+it.file.name);
    a.appendChild(s);a.appendChild(x);
    r.appendChild(c);r.appendChild(n);r.appendChild(a);
    return r;
  }

  function render(animate){
    var list=$("list");
    list.textContent="";
    list.classList.toggle("animate",!!animate);
    var total=0;
    for(var k=0;k<items.length;k++)total+=items[k].file.size;
    $("count").textContent=items.length?plural(items.length)+" · "+fmt(total):"No files yet";
    syncControls();
    if(!items.length){
      var e=document.createElement("div");
      e.className="empty";
      e.textContent="Your files and their new names will appear here.";
      list.appendChild(e);
      return;
    }
    if(shown<PAGE)shown=PAGE;
    if(shown>items.length)shown=items.length;
    var frag=document.createDocumentFragment();
    for(var i=0;i<shown;i++)frag.appendChild(buildRow(items[i]));
    if(items.length>shown){
      var more=document.createElement("div");more.className="more";
      var left=items.length-shown;
      var b1=document.createElement("button");b1.type="button";b1.dataset.act="more";
      b1.textContent="Show "+Math.min(PAGE,left)+" more";
      var b2=document.createElement("button");b2.type="button";b2.dataset.act="all";
      b2.textContent="Show all ("+left+" hidden)";
      more.appendChild(b1);more.appendChild(b2);
      frag.appendChild(more);
    }
    list.appendChild(frag);
  }

  function removeItem(it){
    var i=items.indexOf(it);
    if(i>-1)items.splice(i,1);
    byId.delete(it.id);
    render(false);
  }

  function addFiles(fl,skipped){
    if(busy){status("Please wait until saving finishes before adding files.",true);return}
    var arr=Array.prototype.slice.call(fl||[]);
    if(!arr.length){
      if(skipped)status("Folders can't be added. Select the files inside them instead.",true);
      return;
    }
    var taken=new Set();
    items.forEach(function(it){taken.add(it.base.toLowerCase())});
    var fresh=arr.map(function(f){
      var it={id:nextId++,file:f,ext:splitExt(f.name,f.type),base:"",name:""};
      return it;
    });
    assignBases(fresh,taken);           // existing files keep their names
    fresh.forEach(function(it){
      it.name=fullName(it);
      items.push(it);byId.set(it.id,it);
    });
    render(true);
    status(plural(arr.length)+" added."+(skipped?" Skipped "+skipped+(skipped===1?" folder.":" folders."):""));
  }

  /* ---------- downloads ---------- */
  function triggerDownload(blob,filename,keepMs){
    var url=URL.createObjectURL(blob);
    var a=document.createElement("a");
    a.href=url;
    a.download=filename;
    a.rel="noopener";
    a.hidden=true;
    document.body.appendChild(a);
    a.click();
    setTimeout(function(){if(a.parentNode)a.parentNode.removeChild(a);URL.revokeObjectURL(url)},keepMs||30000);
  }
  function saveOne(it){
    try{
      triggerDownload(it.file,it.name);
      status("Saving "+it.name+".");
    }catch(e){status("Could not save "+it.name+".",true)}
  }

  async function saveEach(){
    if(!items.length||busy)return;
    var snap=items.slice();
    setBusy(true);
    var done=0;
    try{
      for(var i=0;i<snap.length;i++){
        if(cancelled)break;
        status("Saving file "+(i+1)+" of "+snap.length+".");
        progress(i/snap.length);
        triggerDownload(snap[i].file,snap[i].name);
        done++;
        await wait(450);
      }
      progress(1);
      if(cancelled)status("Cancelled after "+plural(done)+".");
      else status("Finished saving "+plural(done)+". If any are missing, allow multiple downloads in your browser settings, or use Save as ZIP.");
      await wait(600);
    }catch(e){status("Something went wrong while saving.",true)}
    progress(null);
    setBusy(false);
  }

  /* ---------- streaming ZIP (store-only) ----------
     Files are never loaded into memory all at once: each is read in 4 MB
     chunks to compute its CRC-32, then the ZIP is assembled as a Blob that
     merely references the original File objects. Large sets are split into
     several ZIP parts so no single download gets too big. */
  var CRC_TABLE=(function(){
    var t=new Uint32Array(256);
    for(var n=0;n<256;n++){var c=n;for(var k=0;k<8;k++)c=c&1?(0xEDB88320^(c>>>1)):(c>>>1);t[n]=c>>>0}
    return t;
  })();
  function crcUpdate(crc,buf){
    var t=CRC_TABLE;
    for(var i=0,n=buf.length;i<n;i++)crc=t[(crc^buf[i])&255]^(crc>>>8);
    return crc;
  }
  function readChunk(file,start,end){
    var b=file.slice(start,end);
    if(b.arrayBuffer)return b.arrayBuffer();
    return new Promise(function(res,rej){
      var r=new FileReader();
      r.onload=function(){res(r.result)};
      r.onerror=function(){rej(r.error||new Error("read failed"))};
      r.readAsArrayBuffer(b);
    });
  }
  async function crcOfFile(file,onBytes){
    var crc=0xFFFFFFFF,size=file.size;
    for(var o=0;o<size;o+=CHUNK){
      if(cancelled)throw new Error("cancelled");
      var buf=new Uint8Array(await readChunk(file,o,Math.min(size,o+CHUNK)));
      crc=crcUpdate(crc,buf);
      onBytes(buf.length);
    }
    return (crc^0xFFFFFFFF)>>>0;
  }
  function dosTime(ms){
    var d=new Date(ms);
    if(isNaN(d.getTime())||d.getFullYear()<1980)d=new Date(1980,0,1);
    if(d.getFullYear()>2107)d=new Date(2107,11,31);
    return {
      time:(d.getHours()<<11)|(d.getMinutes()<<5)|(d.getSeconds()>>1),
      date:((d.getFullYear()-1980)<<9)|((d.getMonth()+1)<<5)|d.getDate()
    };
  }
  var enc=new TextEncoder();
  function buildPart(entries){
    var parts=[],central=[],offset=0,cdSize=0;
    entries.forEach(function(e){
      var nm=enc.encode(e.name),dt=dosTime(e.file.lastModified);
      var lh=new DataView(new ArrayBuffer(30));
      lh.setUint32(0,0x04034b50,true);lh.setUint16(4,20,true);lh.setUint16(6,0x0800,true);lh.setUint16(8,0,true);
      lh.setUint16(10,dt.time,true);lh.setUint16(12,dt.date,true);
      lh.setUint32(14,e.crc,true);lh.setUint32(18,e.file.size,true);lh.setUint32(22,e.file.size,true);
      lh.setUint16(26,nm.length,true);lh.setUint16(28,0,true);
      var cd=new DataView(new ArrayBuffer(46));
      cd.setUint32(0,0x02014b50,true);cd.setUint16(4,20,true);cd.setUint16(6,20,true);cd.setUint16(8,0x0800,true);cd.setUint16(10,0,true);
      cd.setUint16(12,dt.time,true);cd.setUint16(14,dt.date,true);
      cd.setUint32(16,e.crc,true);cd.setUint32(20,e.file.size,true);cd.setUint32(24,e.file.size,true);
      cd.setUint16(28,nm.length,true);cd.setUint16(30,0,true);cd.setUint16(32,0,true);cd.setUint16(34,0,true);cd.setUint16(36,0,true);
      cd.setUint32(38,0,true);cd.setUint32(42,offset,true);
      parts.push(lh.buffer,nm,e.file);
      central.push(cd.buffer,nm);
      offset+=30+nm.length+e.file.size;
      cdSize+=46+nm.length;
    });
    var end=new DataView(new ArrayBuffer(22));
    end.setUint32(0,0x06054b50,true);end.setUint16(8,entries.length,true);end.setUint16(10,entries.length,true);
    end.setUint32(12,cdSize,true);end.setUint32(16,offset,true);
    return new Blob(parts.concat(central,[end.buffer]),{type:"application/zip"});
  }
  function entrySize(it){return 30+enc.encode(it.name).length+it.file.size+46+enc.encode(it.name).length}

  async function saveZip(){
    if(!items.length||busy)return;
    var snap=items.slice();
    setBusy(true);
    progress(0);
    var zn=clean($("zipname").value).replace(/\.zip$/i,"")||"renamed-files";
    var skipped=[],unreadable=[];
    try{
      // Plan parts by size first, so part names ("part 2 of 3") are known up front.
      var plan=[],cur=[],curBytes=0,totalBytes=0;
      snap.forEach(function(it){
        if(it.file.size>MAX_ENTRY_BYTES){skipped.push(it);return}
        var sz=entrySize(it);
        if(cur.length&&(curBytes+sz>MAX_PART_BYTES||cur.length>=MAX_PART_ENTRIES)){plan.push(cur);cur=[];curBytes=0}
        cur.push(it);curBytes+=sz;totalBytes+=it.file.size;
      });
      if(cur.length)plan.push(cur);
      var processed=0;
      var ui=throttle(function(){
        var p=totalBytes?processed/totalBytes:1;
        progress(p);
        status("Preparing ZIP"+(plan.length>1?" ("+plan.length+" parts)":"")+": "+Math.round(p*100)+"%.");
      },120);
      var saved=0,savedFiles=0;
      for(var pi=0;pi<plan.length;pi++){
        var entries=[];
        for(var j=0;j<plan[pi].length;j++){
          var it=plan[pi][j];
          try{
            var crc=await crcOfFile(it.file,function(n){processed+=n;ui()});
            entries.push({name:it.name,file:it.file,crc:crc});
          }catch(err){
            if(cancelled)throw err;
            unreadable.push(it);
          }
          if(it.file.size===0)ui();
        }
        if(!entries.length)continue;
        var label=plan.length>1?zn+"-part"+(pi+1)+"-of-"+plan.length+".zip":zn+".zip";
        triggerDownload(buildPart(entries),label,300000);
        saved++;savedFiles+=entries.length;
        if(pi<plan.length-1)await wait(1500);
      }
      progress(1);
      var msg=saved?"Saved "+(saved>1?saved+" ZIP parts":zn+".zip")+" with "+plural(savedFiles)+".":"Nothing was saved.";
      var notes=[];
      if(unreadable.length)notes.push(plural(unreadable.length)+" could not be read (moved, changed or a folder) and were left out");
      if(skipped.length)notes.push(plural(skipped.length)+" over 4 GB can't go in a ZIP; use Save each file");
      status(msg+(notes.length?" "+notes.join("; ")+".":""),!saved||notes.length>0);
      await wait(400);
    }catch(e){
      if(cancelled)status("ZIP creation cancelled.");
      else status("The ZIP file could not be created. Try again with fewer files.",true);
    }
    progress(null);
    setBusy(false);
  }

  /* ---------- events ---------- */
  function filesFromDrop(dt){
    var files=[],skipped=0,its=dt&&dt.items;
    if(its&&its.length&&its[0].webkitGetAsEntry){
      for(var i=0;i<its.length;i++){
        if(its[i].kind!=="file")continue;
        var ent=its[i].webkitGetAsEntry(),f=its[i].getAsFile();
        if(ent&&ent.isDirectory){skipped++;continue}
        if(f)files.push(f);
      }
      return {files:files,skipped:skipped};
    }
    return {files:dt&&dt.files?dt.files:[],skipped:0};
  }

  $("pick").addEventListener("click",function(e){e.stopPropagation();$("picker").click()});
  $("picker").addEventListener("change",function(e){
    var copy=Array.prototype.slice.call(e.target.files||[]);   // copy before resetting the input
    e.target.value="";
    addFiles(copy);
  });
  var d=$("drop");
  d.addEventListener("click",function(e){if(!busy&&!e.target.closest("button"))$("picker").click()});
  ["dragenter","dragover"].forEach(function(t){
    d.addEventListener(t,function(e){e.preventDefault();d.classList.add("over")});
  });
  ["dragleave","drop"].forEach(function(t){
    d.addEventListener(t,function(e){e.preventDefault();d.classList.remove("over")});
  });
  d.addEventListener("drop",function(e){
    var r=filesFromDrop(e.dataTransfer);   // must be read synchronously
    addFiles(r.files,r.skipped);
  });
  ["dragover","drop"].forEach(function(t){
    window.addEventListener(t,function(e){e.preventDefault()});
  });
  $("list").addEventListener("click",function(e){
    var b=e.target.closest&&e.target.closest("button[data-act]");
    if(!b)return;
    var act=b.dataset.act;
    if(act==="more"||act==="all"){
      shown=act==="all"?items.length:shown+PAGE;
      render(false);
      return;
    }
    var row=b.closest(".row");
    var it=row&&byId.get(Number(row.dataset.id));
    if(!it)return;
    if(act==="save")saveOne(it);
    else if(act==="remove"&&!busy)removeItem(it);
  });
  $("reroll").addEventListener("click",function(){if(busy)return;rerollAll();render(false);status("Names randomized again.")});
  $("clear").addEventListener("click",function(){
    if(busy)return;
    items=[];byId.clear();shown=0;render(false);status("");
  });
  $("zip").addEventListener("click",saveZip);
  $("each").addEventListener("click",saveEach);
  $("cancel").addEventListener("click",function(){cancelled=true;status("Cancelling…")});
  $("len").addEventListener("change",function(){$("len").value=getLen();if(items.length){rerollAll();render(false)}});
  $("mode").addEventListener("change",function(){syncControls();if(items.length){rerollAll();render(false)}});
  $("keepext").addEventListener("change",function(){applyNames();render(false)});
  var prefixTimer=0;
  $("prefix").addEventListener("input",function(){
    clearTimeout(prefixTimer);
    prefixTimer=setTimeout(function(){applyNames();render(false)},150);
  });
  window.addEventListener("beforeunload",function(e){
    if(busy){e.preventDefault();e.returnValue=""}
  });
  window.addEventListener("unhandledrejection",function(e){
    e.preventDefault();
    if(busy){progress(null);setBusy(false)}
    status("Something went wrong. Please try again.",true);
  });

  render(false);
})();
