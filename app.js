const $ = (id) => document.getElementById(id);

const canvas = $("mainCanvas");
const ctx = canvas.getContext("2d", { willReadFrequently: true });
const stage = $("canvasStage");

let sourceCanvas = document.createElement("canvas");
let sourceCtx = sourceCanvas.getContext("2d", { willReadFrequently: true });
let sourceData = null;
let transformedCache = new Map();
let currentView = "result";
let swipeX = 0.5;
let renderPending = false;

const transforms = {
  red: { label: "Red", fn: (r,g,b) => r / 255 },
  green: { label: "Green", fn: (r,g,b) => g / 255 },
  blue: { label: "Blue", fn: (r,g,b) => b / 255 },
  brightness: { label: "Brightness", fn: (r,g,b) => (r + g + b) / 765 },
  luminance: { label: "Luminance", fn: (r,g,b) => (0.2126*r + 0.7152*g + 0.0722*b) / 255 },
  excessGreen: { label: "Excess green", fn: (r,g,b) => normSigned((2*g-r-b)/510) },
  excessRed: { label: "Excess red", fn: (r,g,b) => normSigned((1.4*r-g)/357) },
  greenRedRatio: { label: "Green/red ratio", fn: (r,g,b) => clamp((g+1)/(r+1)/2) },
  blueGreenRatio: { label: "Blue/green ratio", fn: (r,g,b) => clamp((b+1)/(g+1)/2) },
  saturation: { label: "Saturation", fn: (r,g,b) => rgbToHsv(r,g,b).s },
  hue: { label: "Hue", fn: (r,g,b) => rgbToHsv(r,g,b).h },
  rgbRange: { label: "RGB range", fn: (r,g,b) => (Math.max(r,g,b)-Math.min(r,g,b))/255 },
  darkness: { label: "Darkness", fn: (r,g,b) => 1 - (r+g+b)/765 },
  localVariance: { label: "Local texture", neighborhood: "variance" },
  edge: { label: "Edge density", neighborhood: "edge" },
  fineTexture: { label: "Fine texture", neighborhood: "variance", fixedRadius: 1 },
  mediumTexture: { label: "Medium texture", neighborhood: "variance", fixedRadius: 3 },
  broadTexture: { label: "Broad texture", neighborhood: "variance", fixedRadius: 7 }
};

const presets = {
  natural: {
    title: "Natural colour",
    description: "Original RGB channels with no spectral substitution.",
    channels: ["red","green","blue"],
    blend: "normal",
    opacity: 1,
    code: "R = Red · G = Green · B = Blue",
    notes: ["Reference view for visual validation.", "Useful for identifying obvious contextual errors in derived products."]
  },
  vegetation: {
    title: "Vegetation separation",
    description: "Amplifies green dominance, red response, and blue-green relationships.",
    channels: ["excessRed","excessGreen","blueGreenRatio"],
    blend: "normal",
    opacity: 1,
    code: "R = Excess Red · G = Excess Green · B = Blue/Green",
    notes: ["Useful for separating leafy vegetation, exposed ground, and blue-dark surfaces.", "Conifer and shadow may overlap; inspect texture and context."]
  },
  materials: {
    title: "Surface materials",
    description: "Combines brightness, saturation, and red dominance for roads, roofs, soil, and aggregate.",
    channels: ["brightness","saturation","excessRed"],
    blend: "overlay",
    opacity: .88,
    code: "R = Brightness · G = Saturation · B = Excess Red",
    notes: ["Bright neutral surfaces often separate from colourful vegetation.", "Metal roofs and pale gravel may respond similarly."]
  },
  wetness: {
    title: "Wetness screening",
    description: "Highlights dark, blue-shifted, low-saturation surfaces.",
    channels: ["darkness","blueGreenRatio","saturation"],
    blend: "screen",
    opacity: .82,
    code: "R = Darkness · G = Blue/Green · B = Saturation",
    notes: ["Candidate water and wet-ground view only.", "Deep canopy shadow can resemble open water in RGB imagery."]
  },
  forest: {
    title: "Forest texture",
    description: "Combines local texture, green response, and darkness to expose canopy structure.",
    channels: ["localVariance","excessGreen","darkness"],
    blend: "softlight",
    opacity: .92,
    code: "R = Local Texture · G = Excess Green · B = Darkness",
    notes: ["Useful for canopy gaps, coarse conifer texture, and shrub mosaics.", "Texture scale should match the imagery resolution."]
  },
  disturbance: {
    title: "Disturbance",
    description: "Emphasizes red dominance, edges, and bright exposed surfaces.",
    channels: ["excessRed","edge","brightness"],
    blend: "overlay",
    opacity: .9,
    code: "R = Excess Red · G = Edge Density · B = Brightness",
    notes: ["Can help reveal access roads, clearing edges, and exposed soil.", "Dry vegetation and some rooftops may be false positives."]
  },
  multiscale: {
    title: "Multi-scale texture",
    description: "Maps fine, medium, and broad texture to RGB.",
    channels: ["fineTexture","mediumTexture","broadTexture"],
    blend: "normal",
    opacity: 1,
    code: "R = Fine · G = Medium · B = Broad texture",
    notes: ["Colour indicates the dominant scale of spatial variation.", "Especially useful for distinguishing fields, shrublands, and forest stands."]
  }
};

function clamp(v, min=0, max=1) { return Math.max(min, Math.min(max, v)); }
function normSigned(v) { return clamp(v * .5 + .5); }
function lerp(a,b,t) { return a + (b-a)*t; }

function rgbToHsv(r,g,b) {
  r/=255; g/=255; b/=255;
  const max=Math.max(r,g,b), min=Math.min(r,g,b), d=max-min;
  let h=0;
  if (d !== 0) {
    if (max===r) h=((g-b)/d)%6;
    else if (max===g) h=(b-r)/d+2;
    else h=(r-g)/d+4;
    h/=6; if (h<0) h+=1;
  }
  return {h, s:max===0?0:d/max, v:max};
}

function hsvToRgb(h,s,v) {
  const i=Math.floor(h*6), f=h*6-i, p=v*(1-s), q=v*(1-f*s), t=v*(1-(1-f)*s);
  let r,g,b;
  switch(i%6){case 0:r=v;g=t;b=p;break;case 1:r=q;g=v;b=p;break;case 2:r=p;g=v;b=t;break;case 3:r=p;g=q;b=v;break;case 4:r=t;g=p;b=v;break;default:r=v;g=p;b=q;}
  return [r*255,g*255,b*255];
}

function blend(base, top, mode) {
  const b=base/255, t=top/255;
  let out=t;
  if(mode==="multiply") out=b*t;
  else if(mode==="screen") out=1-(1-b)*(1-t);
  else if(mode==="overlay") out=b<.5?2*b*t:1-2*(1-b)*(1-t);
  else if(mode==="difference") out=Math.abs(b-t);
  else if(mode==="softlight") out=(1-2*t)*b*b+2*t*b;
  return clamp(out)*255;
}

function applyTone(v) {
  const contrast = Number($("contrast").value);
  const gamma = Number($("gamma").value);
  let x = (v - .5) * contrast + .5;
  x = clamp(x);
  return Math.pow(x, 1/gamma);
}

function populateSelect(select, selected) {
  select.innerHTML = Object.entries(transforms).map(([k,v]) => `<option value="${k}">${v.label}</option>`).join("");
  select.value = selected;
}

populateSelect($("previewTransform"), "excessGreen");
populateSelect($("channelR"), "red");
populateSelect($("channelG"), "green");
populateSelect($("channelB"), "blue");

function scheduleRender(clearCache=false) {
  if(clearCache) transformedCache.clear();
  if(renderPending) return;
  renderPending = true;
  requestAnimationFrame(() => {
    renderPending = false;
    render();
  });
}

function setSourceFromCanvas(c) {
  const maxDim = 1280;
  const scale = Math.min(1, maxDim / Math.max(c.width, c.height));
  sourceCanvas.width = Math.round(c.width*scale);
  sourceCanvas.height = Math.round(c.height*scale);
  sourceCtx.drawImage(c,0,0,sourceCanvas.width,sourceCanvas.height);
  sourceData = sourceCtx.getImageData(0,0,sourceCanvas.width,sourceCanvas.height);
  transformedCache.clear();
  $("imageDimensions").textContent = `${sourceCanvas.width} × ${sourceCanvas.height}`;
  updateStats();
  resizeCanvas();
  render();
}

function generateSample() {
  const c = document.createElement("canvas");
  c.width = 1100; c.height = 760;
  const x = c.getContext("2d");
  const g = x.createLinearGradient(0,0,0,c.height);
  g.addColorStop(0,"#95b9c5"); g.addColorStop(.42,"#b9c9a8"); g.addColorStop(1,"#8c7958");
  x.fillStyle=g; x.fillRect(0,0,c.width,c.height);

  // water
  x.beginPath();
  x.moveTo(0,480); x.bezierCurveTo(200,410,380,520,570,460); x.bezierCurveTo(760,400,920,500,1100,430);
  x.lineTo(1100,650); x.bezierCurveTo(830,610,620,700,390,630); x.bezierCurveTo(210,580,100,650,0,610); x.closePath();
  const wg=x.createLinearGradient(0,430,0,650); wg.addColorStop(0,"#486b68"); wg.addColorStop(1,"#1f4247"); x.fillStyle=wg; x.fill();

  // fields
  x.fillStyle="#9bb35b"; x.fillRect(0,150,350,250);
  x.fillStyle="#b5b36d"; x.fillRect(760,120,340,220);
  for(let i=0;i<12;i++){x.fillStyle=i%2?"rgba(255,255,255,.05)":"rgba(55,65,30,.08)";x.fillRect(760+i*28,120,14,220);}

  // road
  x.strokeStyle="#c8b59a"; x.lineWidth=34; x.lineCap="round";
  x.beginPath(); x.moveTo(-30,700); x.bezierCurveTo(300,610,450,430,590,250); x.bezierCurveTo(700,115,860,60,1130,30); x.stroke();
  x.strokeStyle="rgba(80,60,40,.35)"; x.lineWidth=3; x.setLineDash([12,10]); x.stroke(); x.setLineDash([]);

  // forest blobs
  const rng = mulberry32(42);
  for(let i=0;i<1600;i++){
    const left = rng()<.55;
    const px = left ? rng()*680 : 370+rng()*730;
    const py = left ? rng()*500 : 250+rng()*510;
    if((px<350&&py>150&&py<400)||(px>760&&py>120&&py<340)) continue;
    const rr=2+rng()*8;
    const conifer=rng()<.42;
    const shade=conifer?40+rng()*35:55+rng()*65;
    x.fillStyle=conifer?`rgb(${25+rng()*20},${shade+20},${35+rng()*25})`:`rgb(${45+rng()*45},${shade+35},${35+rng()*35})`;
    x.beginPath(); x.arc(px,py,rr,0,Math.PI*2); x.fill();
  }

  // wetland shrubs
  for(let i=0;i<420;i++){
    const px=rng()*1100, py=405+rng()*210;
    x.fillStyle=`rgba(${65+rng()*35},${85+rng()*55},${45+rng()*35},.72)`;
    x.beginPath(); x.arc(px,py,1.5+rng()*5,0,Math.PI*2); x.fill();
  }

  // buildings
  [[180,90],[905,370],[650,150],[520,620]].forEach(([px,py],i)=>{
    x.save(); x.translate(px,py); x.rotate((i-.8)*.17);
    x.fillStyle=i%2?"#b95b4b":"#d6d1be"; x.fillRect(-18,-11,36,22);
    x.fillStyle="rgba(0,0,0,.25)"; x.fillRect(-20,11,40,5); x.restore();
  });

  setSourceFromCanvas(c);
}

function mulberry32(a){return function(){let t=a+=0x6D2B79F5;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return((t^t>>>14)>>>0)/4294967296}}

function getBand(name) {
  const radius = transforms[name]?.fixedRadius || Number($("textureRadius").value);
  const key = `${name}:${radius}`;
  if(transformedCache.has(key)) return transformedCache.get(key);
  const {width:w,height:h,data} = sourceData;
  const out = new Float32Array(w*h);
  const t = transforms[name];

  if(!t.neighborhood) {
    for(let i=0,p=0;i<data.length;i+=4,p++) out[p]=t.fn(data[i],data[i+1],data[i+2]);
  } else {
    const lum = new Float32Array(w*h);
    for(let i=0,p=0;i<data.length;i+=4,p++) lum[p]=(0.2126*data[i]+0.7152*data[i+1]+0.0722*data[i+2])/255;
    if(t.neighborhood==="edge"){
      for(let y=1;y<h-1;y++) for(let x=1;x<w-1;x++){
        const p=y*w+x;
        const gx=-lum[p-w-1]-2*lum[p-1]-lum[p+w-1]+lum[p-w+1]+2*lum[p+1]+lum[p+w+1];
        const gy=-lum[p-w-1]-2*lum[p-w]-lum[p-w+1]+lum[p+w-1]+2*lum[p+w]+lum[p+w+1];
        out[p]=clamp(Math.hypot(gx,gy)*1.5);
      }
    } else {
      // box-filter variance using integral images
      const iw=w+1, integral=new Float64Array((w+1)*(h+1)), integral2=new Float64Array((w+1)*(h+1));
      for(let y=1;y<=h;y++){
        let row=0,row2=0;
        for(let x=1;x<=w;x++){
          const v=lum[(y-1)*w+(x-1)]; row+=v; row2+=v*v;
          integral[y*iw+x]=integral[(y-1)*iw+x]+row;
          integral2[y*iw+x]=integral2[(y-1)*iw+x]+row2;
        }
      }
      for(let y=0;y<h;y++) for(let x=0;x<w;x++){
        const x0=Math.max(0,x-radius), x1=Math.min(w-1,x+radius), y0=Math.max(0,y-radius), y1=Math.min(h-1,y+radius);
        const A=y0*iw+x0, B=y0*iw+x1+1, C=(y1+1)*iw+x0, D=(y1+1)*iw+x1+1;
        const n=(x1-x0+1)*(y1-y0+1);
        const sum=integral[D]-integral[B]-integral[C]+integral[A];
        const sum2=integral2[D]-integral2[B]-integral2[C]+integral2[A];
        const variance=Math.max(0,sum2/n-(sum/n)*(sum/n));
        out[y*w+x]=clamp(Math.sqrt(variance)*4.2);
      }
    }
  }
  transformedCache.set(key,out);
  return out;
}

function getScore(name, p, bands) {
  const exg=bands.excessGreen[p], exr=bands.excessRed[p], bright=bands.brightness[p], dark=1-bright, sat=bands.saturation[p], tex=bands.localVariance[p], bgr=bands.blueGreenRatio[p];
  if(name==="vegetationScore") return clamp(.48*exg + .24*sat + .18*tex + .1*(1-exr));
  if(name==="waterScore") return clamp(.42*dark + .28*bgr + .2*(1-sat) + .1*(1-tex));
  if(name==="bareScore") return clamp(.42*exr + .28*bright + .2*(1-exg) + .1*(1-tex));
  return clamp(.34*bright + .26*(1-sat) + .24*tex + .16*exr);
}

function render() {
  if(!sourceData) return;
  const w=sourceCanvas.width,h=sourceCanvas.height;
  const off=document.createElement("canvas"); off.width=w;off.height=h;
  const octx=off.getContext("2d");
  const out=octx.createImageData(w,h);
  const sd=sourceData.data;

  const rBand=getBand($("channelR").value);
  const gBand=getBand($("channelG").value);
  const bBand=getBand($("channelB").value);
  const previewBand=getBand($("previewTransform").value);
  const opacity=Number($("blendOpacity").value);
  const mode=$("blendMode").value;
  const showMask=$("showClassification").checked;
  const threshold=Number($("classThreshold").value);
  const maskOpacity=Number($("maskOpacity").value);
  const maskRgb=hexToRgb($("maskColor").value);
  const scoreName=$("classScore").value;
  const scoreBands = showMask ? {
    excessGreen:getBand("excessGreen"), excessRed:getBand("excessRed"), brightness:getBand("brightness"),
    saturation:getBand("saturation"), localVariance:getBand("localVariance"), blueGreenRatio:getBand("blueGreenRatio")
  } : null;

  for(let p=0,i=0;p<w*h;p++,i+=4){
    const orig=[sd[i],sd[i+1],sd[i+2]];
    let comp=[applyTone(rBand[p])*255,applyTone(gBand[p])*255,applyTone(bBand[p])*255];
    if(mode==="luminosity"){
      const hsv=rgbToHsv(orig[0],orig[1],orig[2]);
      const val=(comp[0]+comp[1]+comp[2])/(3*255);
      comp=hsvToRgb(hsv.h,hsv.s,val);
    } else if(mode!=="normal"){
      comp=comp.map((v,k)=>blend(orig[k],v,mode));
    }
    let final=orig.map((v,k)=>lerp(v,comp[k],opacity));

    if(showMask && getScore(scoreName,p,scoreBands)>=threshold){
      final=final.map((v,k)=>lerp(v,maskRgb[k],maskOpacity));
    }

    if(currentView==="original") final=orig;
    else if(currentView==="transform"){
      const v=applyTone(previewBand[p])*255;
      final=[v,v,v];
    }
    out.data[i]=final[0];out.data[i+1]=final[1];out.data[i+2]=final[2];out.data[i+3]=255;
  }
  octx.putImageData(out,0,0);

  const rect=stage.getBoundingClientRect();
  const dpr=Math.min(2,window.devicePixelRatio||1);
  canvas.width=Math.round(rect.width*dpr);canvas.height=Math.round(rect.height*dpr);
  canvas.style.width=rect.width+"px";canvas.style.height=rect.height+"px";
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.clearRect(0,0,rect.width,rect.height);

  const scale=Math.min(rect.width/w,rect.height/h);
  const dw=w*scale,dh=h*scale,dx=(rect.width-dw)/2,dy=(rect.height-dh)/2;

  if(currentView==="swipe"){
    ctx.drawImage(sourceCanvas,dx,dy,dw,dh);
    ctx.save();
    ctx.beginPath();ctx.rect(0,0,rect.width*swipeX,rect.height);ctx.clip();
    ctx.drawImage(off,dx,dy,dw,dh);
    ctx.restore();
    $("swipeDivider").classList.remove("hidden");
    $("swipeDivider").style.left=`${swipeX*100}%`;
  } else {
    ctx.drawImage(off,dx,dy,dw,dh);
    $("swipeDivider").classList.add("hidden");
  }
  updateLegend();
}

function hexToRgb(hex){const n=parseInt(hex.slice(1),16);return[(n>>16)&255,(n>>8)&255,n&255]}

function resizeCanvas(){ scheduleRender(); }
window.addEventListener("resize", resizeCanvas);

$("imageUpload").addEventListener("change", e=>{
  const file=e.target.files[0]; if(!file)return;
  const img=new Image();
  img.onload=()=>{const c=document.createElement("canvas");c.width=img.naturalWidth;c.height=img.naturalHeight;c.getContext("2d").drawImage(img,0,0);setSourceFromCanvas(c);URL.revokeObjectURL(img.src);};
  img.src=URL.createObjectURL(file);
});

function applyPreset(name) {
  const p=presets[name];
  $("channelR").value=p.channels[0];$("channelG").value=p.channels[1];$("channelB").value=p.channels[2];
  $("blendMode").value=p.blend;$("blendOpacity").value=p.opacity;$("blendOpacityValue").textContent=Math.round(p.opacity*100)+"%";
  $("recipeTitle").textContent=p.title;$("recipeDescription").textContent=p.description;$("recipeCode").textContent=p.code;
  $("interpretationNotes").innerHTML=p.notes.map(n=>`<li>${n}</li>`).join("")+"<li>Validate candidate classes against field data or independent imagery.</li>";
  scheduleRender();
}

$("presetSelect").addEventListener("change",e=>applyPreset(e.target.value));
["channelR","channelG","channelB","previewTransform","blendMode","classScore","maskColor"].forEach(id=>$(id).addEventListener("change",()=>scheduleRender()));
[
  ["contrast","contrastValue",v=>Number(v).toFixed(2)+"×",true],
  ["gamma","gammaValue",v=>Number(v).toFixed(2),true],
  ["textureRadius","textureRadiusValue",v=>v+" px",true],
  ["blendOpacity","blendOpacityValue",v=>Math.round(v*100)+"%",false],
  ["classThreshold","classThresholdValue",v=>Number(v).toFixed(2),false],
  ["maskOpacity","maskOpacityValue",v=>Math.round(v*100)+"%",false]
].forEach(([id,out,fmt,clear])=>$(id).addEventListener("input",e=>{$(out).textContent=fmt(e.target.value);scheduleRender(clear)}));
$("showClassification").addEventListener("change",()=>scheduleRender());

document.querySelectorAll(".segmented button").forEach(btn=>btn.addEventListener("click",()=>{
  document.querySelectorAll(".segmented button").forEach(b=>b.classList.remove("active"));
  btn.classList.add("active"); currentView=btn.dataset.view; scheduleRender();
}));

function swipeFromEvent(e){
  const rect=stage.getBoundingClientRect();
  const x=e.touches?e.touches[0].clientX:e.clientX;
  swipeX=clamp((x-rect.left)/rect.width);scheduleRender();
}
let dragging=false;
stage.addEventListener("pointerdown",e=>{if(currentView==="swipe"){dragging=true;swipeFromEvent(e);}});
window.addEventListener("pointermove",e=>{if(dragging)swipeFromEvent(e);});
window.addEventListener("pointerup",()=>dragging=false);

canvas.addEventListener("mousemove",e=>{
  if(!sourceData)return;
  const rect=canvas.getBoundingClientRect(), w=sourceCanvas.width,h=sourceCanvas.height;
  const scale=Math.min(rect.width/w,rect.height/h),dw=w*scale,dh=h*scale,dx=(rect.width-dw)/2,dy=(rect.height-dh)/2;
  const x=Math.floor((e.clientX-rect.left-dx)/scale), y=Math.floor((e.clientY-rect.top-dy)/scale);
  if(x<0||y<0||x>=w||y>=h){$("pixelReadout").textContent="Outside image";return;}
  const i=(y*w+x)*4,d=sourceData.data;
  $("pixelReadout").textContent=`x ${x}, y ${y} · RGB ${d[i]}, ${d[i+1]}, ${d[i+2]}`;
});

function updateLegend(){
  const preset=presets[$("presetSelect").value];
  $("legendTitle").textContent=currentView==="transform"?transforms[$("previewTransform").value].label:preset.title;
  $("legendSubtitle").textContent=currentView==="original"?"Original RGB imagery":currentView==="swipe"?"Composite left · original right":currentView==="transform"?"Grayscale synthetic band":preset.description;
  $("legendGradient").style.background=currentView==="transform"
    ?"linear-gradient(90deg,#050806,#7b7b7b,#ffffff)"
    :"linear-gradient(90deg,#17241d,#77975a,#d9ff6c)";
}

function updateStats(){
  const d=sourceData.data; let bright=0,sat=0,veg=0,dark=0,n=d.length/4;
  for(let i=0;i<d.length;i+=4){
    const b=(d[i]+d[i+1]+d[i+2])/765; const s=rgbToHsv(d[i],d[i+1],d[i+2]).s;
    bright+=b;sat+=s;if(2*d[i+1]-d[i]-d[i+2]>35)veg++;if(b<.26)dark++;
  }
  $("meanBrightness").textContent=(bright/n).toFixed(2);
  $("meanSaturation").textContent=(sat/n).toFixed(2);
  $("vegPercent").textContent=Math.round(veg/n*100)+"%";
  $("darkPercent").textContent=Math.round(dark/n*100)+"%";
}

$("resetButton").addEventListener("click",()=>{
  $("contrast").value=1;$("gamma").value=1;$("textureRadius").value=2;$("showClassification").checked=false;
  $("contrastValue").textContent="1.00×";$("gammaValue").textContent="1.00";$("textureRadiusValue").textContent="2 px";
  $("presetSelect").value="natural";applyPreset("natural");currentView="result";
  document.querySelectorAll(".segmented button").forEach(b=>b.classList.toggle("active",b.dataset.view==="result"));
});

$("exportButton").addEventListener("click",()=>{
  const link=document.createElement("a");link.download=`raster-lab-${$("presetSelect").value}.png`;link.href=canvas.toDataURL("image/png");link.click();
});

if("serviceWorker" in navigator) window.addEventListener("load",()=>navigator.serviceWorker.register("sw.js").catch(()=>{}));
generateSample();
applyPreset("natural");
