(function(){
  "use strict";
  var items=[];
  var busy=false;
  var $=function(id){return document.getElementById(id)};
  var ADJ=["amber","brisk","calm","dusty","eager","fuzzy","gentle","hazel","ivory","jolly","keen","lunar","mellow","nimble","olive","plush","quiet","rusty","sunny","tidy","umber","vivid","wild","zesty"];
  var NOUN=["otter","falcon","maple","comet","pebble","lantern","meadow","harbor","cricket","willow","ember","tundra","orchid","canyon","sparrow","breeze","anchor","fern","glacier","marble","nectar","quartz","saddle","thistle"];

  function rnd(n){
    var a=new Uint32Array(1),lim=Math.floor(4294967296/n)*n;
    do{crypto.getRandomValues(a)}while(a[0]>=lim);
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
  function clean(s){return s.replace(/[\\\/:*?"<>|\u0000-\u001f]/g,"").replace(/\s+/g," ").trim()}
  function splitExt(n){
    var i=n.lastIndexOf(".");
    return i>0&&i<n.length-1&&n.length-i<=12?n.slice(i):"";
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

  function assign(){
    var used={},prefix=clean($("prefix").value),keep=$("keepext").checked;
    items.forEach(function(it){
      var name,tries=0;
      do{name=prefix+genBase()+(keep?it.ext:"");tries++}while(used[name.toLowerCase()]&&tries<200);
      if(used[name.toLowerCase()]){
        var n=2,base=name;
        while(used[(base+"-"+n).toLowerCase()])n++;
        name=base+"-"+n;
      }
      used[name.toLowerCase()]=1;
      it.name=name;
    });
  }

  function syncControls(){
    var has=items.length>0;
    $("reroll").disabled=!has||busy;
    $("clear").disabled=!has||busy;
    $("zip").disabled=!has||busy;
    $("each").disabled=!has||busy;
    $("len").disabled=$("mode").value==="words";
  }

  function render(){
    var list=$("list");
    list.textContent="";
    var total=items.reduce(function(a,i){return a+i.file.size},0);
    $("count").textContent=items.length?plural(items.length)+" · "+fmt(total):"No files yet";
    syncControls();
    if(!items.length){
      var e=document.createElement("div");
      e.className="empty";
      e.textContent="Your files and their new names will appear here.";
      list.appendChild(e);
      return;
    }
    var frag=document.createDocumentFragment();
    items.forEach(function(it){
      var r=document.createElement("div");r.className="row";
      var c=document.createElement("span");c.className="chip";
      c.textContent=it.ext?it.ext.slice(1):"file";
      var n=document.createElement("div");n.className="names";
      var w=document.createElement("span");w.className="new";w.textContent=it.name;
      var o=document.createElement("span");o.className="old";o.textContent="Was: "+it.file.name;
      var m=document.createElement("span");m.className="meta";m.textContent=fmt(it.file.size);
      n.appendChild(w);n.appendChild(o);n.appendChild(m);
      var a=document.createElement("div");a.className="acts";
      var s=document.createElement("button");
      s.type="button";s.textContent="Save";s.setAttribute("aria-label","Save "+it.name);
      s.addEventListener("click",function(){saveOne(it)});
      var x=document.createElement("button");
      x.type="button";x.textContent="Remove";x.setAttribute("aria-label","Remove "+it.file.name);
      x.addEventListener("click",function(){
        var i=items.indexOf(it);
        if(i>-1)items.splice(i,1);
        render();
      });
      a.appendChild(s);a.appendChild(x);
      r.appendChild(c);r.appendChild(n);r.appendChild(a);
      frag.appendChild(r);
    });
    list.appendChild(frag);
  }

  function refresh(){
    if(!items.length)return;
    assign();
    render();
  }

  function addFiles(fl){
    var arr=Array.prototype.slice.call(fl||[]);
    if(!arr.length)return;
    arr.forEach(function(f){items.push({file:f,ext:splitExt(f.name),name:""})});
    assign();
    render();
    status(plural(arr.length)+" added.");
  }

  function triggerDownload(blob,filename){
    var url=URL.createObjectURL(blob);
    var a=document.createElement("a");
    a.href=url;
    a.download=filename;
    a.rel="noopener";
    a.hidden=true;
    document.body.appendChild(a);
    a.click();
    setTimeout(function(){document.body.removeChild(a);URL.revokeObjectURL(url)},60000);
  }

  function saveOne(it){
    try{
      triggerDownload(it.file,it.name);
      status("Saving "+it.name+".");
    }catch(e){status("Could not save "+it.name+".",true)}
  }

  async function saveEach(){
    if(!items.length||busy)return;
    busy=true;syncControls();
    try{
      for(var i=0;i<items.length;i++){
        status("Saving file "+(i+1)+" of "+items.length+".");
        progress(i/items.length);
        triggerDownload(items[i].file,items[i].name);
        await wait(450);
      }
      progress(1);
      status("Finished saving "+plural(items.length)+". If any are missing, allow multiple downloads in your browser settings.");
      await wait(600);
    }catch(e){status("Something went wrong while saving.",true)}
    progress(null);
    busy=false;syncControls();
  }

  async function saveZip(){
    if(!items.length||busy)return;
    if(!window.JSZip){status("The ZIP library did not load. Please reload the page.",true);return}
    busy=true;syncControls();
    status("Creating the ZIP file.");
    progress(0);
    try{
      var z=new JSZip();
      items.forEach(function(it){z.file(it.name,it.file)});
      var blob=await z.generateAsync({type:"blob",compression:"STORE",streamFiles:true},function(m){
        progress(m.percent/100);
        status("Creating the ZIP file: "+Math.round(m.percent)+"%.");
      });
      var zn=clean($("zipname").value)||"renamed-files";
      triggerDownload(blob,zn+".zip");
      status("Saved "+zn+".zip with "+plural(items.length)+".");
      await wait(400);
    }catch(e){status("The ZIP file could not be created. Try again with fewer files.",true)}
    progress(null);
    busy=false;syncControls();
  }

  $("pick").addEventListener("click",function(e){e.stopPropagation();$("picker").click()});
  $("picker").addEventListener("change",function(e){addFiles(e.target.files);e.target.value=""});
  var d=$("drop");
  d.addEventListener("click",function(e){if(!e.target.closest("button"))$("picker").click()});
  ["dragenter","dragover"].forEach(function(t){
    d.addEventListener(t,function(e){e.preventDefault();d.classList.add("over")});
  });
  ["dragleave","drop"].forEach(function(t){
    d.addEventListener(t,function(e){e.preventDefault();d.classList.remove("over")});
  });
  d.addEventListener("drop",function(e){
    if(e.dataTransfer&&e.dataTransfer.files)addFiles(e.dataTransfer.files);
  });
  ["dragover","drop"].forEach(function(t){
    window.addEventListener(t,function(e){e.preventDefault()});
  });
  $("reroll").addEventListener("click",function(){refresh();status("Names randomized again.")});
  $("clear").addEventListener("click",function(){items=[];render();status("")});
  $("zip").addEventListener("click",saveZip);
  $("each").addEventListener("click",saveEach);
  $("len").addEventListener("change",function(){$("len").value=getLen();refresh()});
  $("mode").addEventListener("change",function(){syncControls();refresh()});
  $("keepext").addEventListener("change",refresh);
  $("prefix").addEventListener("input",refresh);

  render();
})();
