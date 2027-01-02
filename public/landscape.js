// Local-time player artwork. The desktop caption overlay is rendered separately.
export function themeAt(hour) {
  return hour < 4 || hour >= 20 ? 'night' : hour < 7 ? 'dawn' : hour < 17 ? 'day' : 'sunset'
}
export function startLandscape(prefs, isBackground) {
const main=document.getElementById('app'), sky=document.getElementById('soundscape')
const c=sky.getContext('2d'),TAU=Math.PI*2
let id=-1,clock=1.5,seed=89
function rand(){return (seed=seed*16807%2147483647)/2147483647}
function buffer(w,h){let a=document.createElement('canvas');a.width=w;a.height=h;return a.getContext('2d')}
let palettes=[
['#ffb9cf','#ffdcda','#ffebce','#ff9985','#fff8df','#ffd6bc','#ef98af','#b86691','#723f76','#402653','#ffdeb0','#fffad5'],
['#76c6ff','#bceaff','#e9fbff','#99deed','#ffffff','#effaff','#bed9ff','#6d9fd4','#3b679f','#193667','#cbfffe','#ffffee'],
['#17143e','#342664','#66489c','#f995b9','#ceadfb','#9164b9','#694b9a','#503477','#322554','#171633','#ffcaad','#fff8d8'],
['#454985','#8e8acb','#ffc4bf','#ffe594','#ffe6cd','#e3b8cb','#b49fcd','#8176af','#524d8a','#262855','#ffdf9b','#fff1bc']]
function oval(g,x,y,r,h,col){g.fillStyle=col;g.beginPath();g.ellipse(x,y,r,h,0,0,TAU);g.fill()}
function gradient(g,h,arr){let k=g.createLinearGradient(0,0,0,h);arr.forEach((v,i)=>k.addColorStop(i/(arr.length-1),v));return k}
function glow(g,x,y,r,col){let k=g.createRadialGradient(x,y,0,x,y,r);k.addColorStop(0,col);k.addColorStop(1,col.slice(0,7)+'00');g.fillStyle=k;g.fillRect(x-r,y-r,r*2,r*2)}
function line(g,x,y,X,Y,col,size=1){g.beginPath();g.moveTo(x,y);g.lineTo(X,Y);g.strokeStyle=col;g.lineWidth=size;g.stroke()}
function tile(layer,p){
 let g=buffer(1800,800)
 if(layer<2){
  for(let j=0;j<20;j++){
   let x=rand()*1800,y=layer?520+rand()*100:370+rand()*230,r=24+rand()*74
   for(let dx of [-1800,0,1800]){
    if(x+dx< -350||x+dx>2150)continue
    let save=seed; seed=37+j*91+layer*101
    let blobs=[]
    for(let n=0;n<34;n++){let u=rand()*2-1,s=(.13+rand()*.43)*r*(1.12-Math.abs(u)*.5);blobs.push([x+dx+u*r*2.4,y-r*(1-u*u)*rand()*.87,s])}
    for(let k=0;k<3;k++)for(let [a,b,s] of blobs)oval(g,a,b+k*r*.21,s*1.45,s,p[4+k])
    for(let n=0;n<7;n++)oval(g,x+dx+rand()*300-150,y+rand()*70,rand()*105+12,rand()*3+1,p[4]+'96')
    seed=save
   }
  }
 }else{
 let dark=p[5+layer]
 for(let x=0;x<1800;){
 let w=Math.min(1800-x,14+rand()*(layer===2?36:71)),y=Math.round(498+layer*45-rand()*(layer===2?134:108))
 g.fillStyle=dark;g.fillRect(x,y,w+1,800-y)
 if(rand()>.42)g.fillRect(x+w*.21,y-9,w*.5,10)
 if(rand()>.7){line(g,x+w/2,y,x+w/2,y-36,dark,2);line(g,x+w/2-7,y-28,x+w/2+7,y-28,dark,1.5)}
 for(let b=y+8;b<740;b+=13)for(let a=x+5;a<x+w-7;a+=10){g.fillStyle=rand()>.77?p[10]+'be':'#ffffff18';g.fillRect(a,b,5,5)}
 x+=w
 }
 }
 return g.canvas
}
let p,tiles,base,petals=Array.from({length:65},()=>[rand(),rand(),rand(),rand()])
function scene(index){
 id=index;p=palettes[id];seed=123
 let g=buffer(1600,800);g.fillStyle=gradient(g,660,p.slice(0,4));g.fillRect(0,0,1600,800)
 glow(g,1290,id===3?470:280,315,id===2?"#f4aeff55":"#fff5a67a");base=g.canvas
 tiles=[0,1,2,3,4].map(i=>tile(i,p))
}
function spark(x,y,r,col){
 c.save();c.translate(x,y);c.fillStyle=col;c.beginPath();c.moveTo(0,-r)
 for(let i=0;i<4;i++){c.quadraticCurveTo(0,0,r,0);c.rotate(Math.PI/2)}c.fill();c.restore()
}
function draw(){
 let t=clock,w=1600,h=800,aspect=(sky.height/sky.width)*2
 c.setTransform(sky.width/w,0,0,sky.height/h,0,0)
 c.drawImage(base,0,0)
 c.save();c.translate(1280,id===3?405:292);c.scale(aspect,1);glow(c,0,0,132,id===2?'#efb6f751':'#ffc872cd')
 c.fillStyle=p[11];c.beginPath()
 if(id===2){
  // Join the two visible arcs at their exact intersections, with no clipped circle.
  const d=Math.hypot(26,22),theta=Math.atan2(-22,26)
  const a=Math.acos((62*62+d*d-58*58)/(124*d))
  const b=Math.acos((58*58+d*d-62*62)/(116*d))
  c.arc(0,0,62,theta+a,theta-a+TAU)
  c.arc(26,-22,58,theta+Math.PI+b,theta+Math.PI-b,true)
 }else c.arc(0,0,62,0,TAU)
 c.closePath();c.fill();c.restore()
 for(let [u,v,k,s] of petals){
 if(id===2||k>.62||id===3&&v<.35)spark(u*1600,105+v*420,3+8*s+3*Math.sin(k*20+t*2.6),'#ffffffdc')
 }
 for(let i=0;i<2;i++){
 let x=-(t*(i?22:10)+i*275)%1800
 c.save();c.globalAlpha=i?.92:.84

 c.drawImage(tiles[i],x,65);c.drawImage(tiles[i],x+1800,65);c.restore()
 }
 c.fillStyle=gradient(c,620,[p[1]+'00',p[1]+'00',p[2]+'51',p[3]+'a0']);c.fillRect(0,0,1600,620)
 c.save();c.translate(800,360);c.scale(1.65,1);glow(c,0,0,390,id===2?'#402f76fa':p[2]+'fb');c.restore()
 if(id===3){
  for(let j=0;j<5;j++){
   let x=(j*471+12*t)%2000-200
   glow(c,x,535+Math.sin(t*.36+j)*23,204,'#ffdaa9a8')
  }
 }
 for(let i=0;i<5;i++){
 let x=((t*34+70*i+56)%1940)-150,y=282+Math.sin(i*47+t*.65)*36-i*7,flap=Math.sin(t*5+i*1.5)*6
 c.beginPath();c.moveTo(x-12,y-flap);c.quadraticCurveTo(x-5,y-5,x,y+3);c.quadraticCurveTo(x+5,y-5,x+12,y-flap);c.strokeStyle=p[9]+'96';c.lineWidth=2;c.stroke()
 }
 c.save();c.translate(0,190);c.scale(1,.76);for(let i=2;i<5;i++){
 let x=-(t*[0,0,12,28,55][i]+i*375)%1800
 c.drawImage(tiles[i],x,0);c.drawImage(tiles[i],x+1800,0)
 }
 c.restore()
 // Elevated train with lit windows, moving independently of the distant streets.
 let tx=1650-(t*144+350)%2800
 c.save();c.translate(tx,578)
 for(let j=0;j<5;j++){
 let x=j*177;c.fillStyle=p[9];c.beginPath();c.roundRect(x,0,174,35,6);c.fill()
 c.fillStyle=p[10];for(let k=0;k<10;k++)c.fillRect(x+8+k*16,6,11,13)
 c.fillStyle=p[6];c.fillRect(x,24,174,3)
 }
 glow(c,1,18,30,'#ffeda5fb');c.restore()
 line(c,0,616,1600,616,p[9],10)
 for(let x=0;x<1700;x+=140)line(c,x,616,x,800,p[9],7)
 let a=270-(t*64)%2100
 for(let x of [a,a+2100]){
 for(let j=0;j<3;j++){
 c.beginPath();c.moveTo(x-2100,356+j*17);c.quadraticCurveTo(x-1050,800+j*20,x,356+j*17);c.strokeStyle=p[9]+'be';c.lineWidth=2;c.stroke()
 c.beginPath();c.moveTo(x,356+j*17);c.quadraticCurveTo(x+1050,800+j*20,x+2100,356+j*17);c.stroke()
 }
 c.fillStyle=p[9];c.fillRect(x-5,336,11,464);c.fillRect(x-36,359,72,6);c.fillRect(x-29,390,58,4)
 for(let k=-1;k<=1;k++)c.fillRect(x+24*k-3,346,6,15)
 }
 c.save();c.translate(800,417);c.scale(2.1,.71)
 let veil=c.createRadialGradient(0,0,40,0,0,285),paper=id===3?'#ffcec9':id===2?'#513478':id===1?'#d2f4ff':'#ffe2d6'
 veil.addColorStop(0,paper);veil.addColorStop(.4,paper+'fa');veil.addColorStop(.74,paper+'88');veil.addColorStop(1,paper+'00')
 c.fillStyle=veil;c.fillRect(-300,-300,600,600);c.restore()
 for(let [u,v,k,s] of petals){
 let x=((u*1900+t*(50+95*k))%1900)-150,y=((v*850+t*(14+22*k))%850)+25*Math.sin(t*1.4+k*40)
 if(y<210 || (x>340&&x<1260&&y<560))continue
 c.save();c.translate(x,y);c.rotate(t*1.7+u*10);c.scale(aspect,1)
 if(id===0)oval(c,0,0,(4+s*9)*Math.max(.16,Math.abs(Math.cos(t*2+k*30))),2+s*2.7,k>.44?'#fff7f2e0':'#ff91a5c9')
 else spark(0,0,3+9*s,'#fffef5cf')
 c.restore()
 }
 c.translate(0,520);c.fillStyle=gradient(c,280,['#17102e00','#1e143caa','#150e2aef']);c.fillRect(0,0,1600,295)
}


const reduced=matchMedia('(prefers-reduced-motion: reduce)')
const names=['sunset','day','night','dawn']
let frame=0,last=0
function moving(){
 return id>=0 && main.classList.contains('performing') && !main.hidden &&
   !reduced.matches && !document.hidden && !isBackground()
}
function tick(now){
 frame=0
 if(!moving())return
 if(now-last>=39){
  clock+=Math.min(0.1,(now-last)/1000)
  last=now
  draw()
 }
 frame=requestAnimationFrame(tick)
}
function wake(){
 if(!frame && moving()){last=performance.now();frame=requestAnimationFrame(tick)}
}
function resize(){
 if(id<0)return
 const ratio=Math.min(devicePixelRatio,1800/innerWidth,1120/innerHeight)
 sky.width=Math.max(1,Math.round(innerWidth*ratio))
 sky.height=Math.max(1,Math.round(innerHeight*ratio))
 draw()
}
function check(){
 const name=prefs.landscape==='auto'?themeAt(new Date().getHours()):prefs.landscape
 const index=names.indexOf(name)
 if(index!==id){
  if(id>=0 && index>=0 && !document.hidden && !reduced.matches){
   const old=sky.cloneNode()
   old.removeAttribute('id')
   old.getContext('2d').drawImage(sky,0,0)
   sky.after(old)
   old.animate([{opacity:1},{opacity:0}],{duration:900}).onfinish=()=>old.remove()
  }
  if(index<0){
   delete document.body.dataset.landscape
   id=-1;tiles=null;base=null;sky.width=1;sky.height=1
  }else{
   scene(index)
   document.body.dataset.landscape=name
   resize()
  }
 }
 wake()
}
let resizeFrame
window.addEventListener('resize',()=>{
 cancelAnimationFrame(resizeFrame)
 resizeFrame=requestAnimationFrame(resize)
})
new MutationObserver(wake).observe(main,{attributes:true,attributeFilter:['class','hidden']})
new MutationObserver(wake).observe(document.body,{attributes:true,attributeFilter:['class']})
reduced.addEventListener('change',wake)
document.addEventListener('visibilitychange',check)
window.addEventListener('focus',check)
window.addEventListener('captionstyle',check)
window.addEventListener('landscapeWake',wake)
setInterval(check,15000)
check()
}
