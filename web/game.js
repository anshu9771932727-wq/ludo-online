import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {Octree} from 'three/addons/math/Octree.js';
import {Capsule} from 'three/addons/math/Capsule.js';
import {Sky} from 'three/addons/objects/Sky.js';
import {EffectComposer} from 'three/addons/postprocessing/EffectComposer.js';
import {RenderPass} from 'three/addons/postprocessing/RenderPass.js';
import {UnrealBloomPass} from 'three/addons/postprocessing/UnrealBloomPass.js';
import {OutputPass} from 'three/addons/postprocessing/OutputPass.js';
const $=i=>document.getElementById(i),V=(x=0,y=0,z=0)=>new T.Vector3(x,y,z),rnd=(a,b)=>a+Math.random()*(b-a);
const R=new T.WebGLRenderer({antialias:true,powerPreference:'high-performance'});document.body.prepend(R.domElement);
R.toneMapping=T.ACESFilmicToneMapping;R.toneMappingExposure=.45;R.shadowMap.type=T.PCFSoftShadowMap;
const scene=new T.Scene(),cam=new T.PerspectiveCamera(75,1,.05,2000);cam.rotation.order='YXZ';
const sunDir=V(.4,.6,.3).normalize(),sky=new Sky();sky.scale.setScalar(1000);sky.material.uniforms.sunPosition.value.copy(sunDir);
sky.material.uniforms.turbidity.value=4;
const env=new T.Scene();env.add(sky);scene.environment=new T.PMREMGenerator(R).fromScene(env).texture;scene.add(sky);
const sun=new T.DirectionalLight(0xfff1dd,1.8);sun.position.copy(sunDir).multiplyScalar(120).add(V(68,0,-60));sun.target.position.set(68,0,-60);
Object.assign(sun.shadow.camera,{left:-70,right:70,top:70,bottom:-70,far:300});sun.shadow.mapSize.set(2048,2048);sun.shadow.bias=-4e-4;sun.shadow.normalBias=.3;scene.add(sun,sun.target);
// procedural grain texture, projected in world space (the map has no textures)
const cv=document.createElement('canvas');cv.width=cv.height=256;const c2=cv.getContext('2d');c2.fillStyle='#ddd';c2.fillRect(0,0,256,256);
for(let i=0;i<9000;i++){const s=rnd(1,6),g=rnd(150,255)|0;c2.fillStyle=`rgba(${g},${g},${g},.6)`;c2.fillRect(rnd(0,256),rnd(0,256),s,s)}
const grain=new T.CanvasTexture(cv);grain.wrapS=grain.wrapT=T.RepeatWrapping;grain.anisotropy=8;
function texture(m){m.roughness=.85;m.metalness=0;m.envMapIntensity=.4;m.color?.multiplyScalar(.6);m.onBeforeCompile=s=>{s.uniforms.grain={value:grain};
 s.vertexShader='varying vec3 wp;\n'+s.vertexShader.replace('#include <project_vertex>','#include <project_vertex>\nwp=(modelMatrix*vec4(transformed,1.)).xyz;');
 s.fragmentShader='varying vec3 wp;uniform sampler2D grain;\n'+s.fragmentShader.replace('#include <color_fragment>',`#include <color_fragment>
 vec3 n=abs(normalize(cross(dFdx(wp),dFdy(wp))));vec2 uv=n.y>.6?wp.xz:(n.x>n.z?wp.zy:wp.xy);
 diffuseColor.rgb*=texture2D(grain,uv*.35).r*texture2D(grain,uv*.06).r*1.5;`)};m.needsUpdate=true}
// light collision grid: triangles stored once, bucketed in 1.5 m squares
class Grid extends Octree{
 fromGraphNode(root){const S=1.5,v=V(),data=[];this.S=S;this.cells=new Map();
  root.updateWorldMatrix(true,true);root.traverse(o=>{if(!o.isMesh)return;const p=o.geometry.attributes.position,ix=o.geometry.index,n=ix?ix.count:p.count;
   for(let i=0;i+2<n;i+=3){const id=data.length/9;let x0=1e9,x1=-1e9,z0=1e9,z1=-1e9;
    for(let k=0;k<3;k++){v.fromBufferAttribute(p,ix?ix.getX(i+k):i+k).applyMatrix4(o.matrixWorld);data.push(v.x,v.y,v.z);x0=Math.min(x0,v.x);x1=Math.max(x1,v.x);z0=Math.min(z0,v.z);z1=Math.max(z1,v.z)}
    for(let x=Math.floor(x0/S);x<=Math.floor(x1/S);x++)for(let z=Math.floor(z0/S);z<=Math.floor(z1/S);z++){const key=x*10000+z;let c=this.cells.get(key);if(!c)this.cells.set(key,c=[]);c.push(id)}}});
  this.data=new Float32Array(data);this.tri=new T.Triangle();return this}
 get(id){const d=this.data,j=id*9,t=this.tri;t.a.fromArray(d,j);t.b.fromArray(d,j+3);t.c.fromArray(d,j+6);return t}
 capsuleIntersect(capsule){const c=new Capsule(capsule.start.clone(),capsule.end.clone(),capsule.radius),S=this.S,r=c.radius,done=new Set();let hit=false;
  for(let x=Math.floor((Math.min(c.start.x,c.end.x)-r)/S);x<=Math.floor((Math.max(c.start.x,c.end.x)+r)/S);x++)
  for(let z=Math.floor((Math.min(c.start.z,c.end.z)-r)/S);z<=Math.floor((Math.max(c.start.z,c.end.z)+r)/S);z++)
   for(const id of this.cells.get(x*10000+z)||[]){if(done.has(id))continue;done.add(id);const res=this.triangleCapsuleIntersect(c,this.get(id));if(res){hit=true;c.translate(res.normal.multiplyScalar(res.depth))}}
  if(!hit)return false;const m=c.getCenter(V()).sub(capsule.getCenter(V())),depth=m.length();return{normal:m.normalize(),depth}}
 rayIntersect(ray){const S=this.S,o=ray.origin,d=ray.direction,q=V();let x=Math.floor(o.x/S),z=Math.floor(o.z/S),best=1e9,id0=-1,pos=null;
  const sx=d.x<0?-1:1,sz=d.z<0?-1:1,dx=d.x?Math.abs(S/d.x):1e9,dz=d.z?Math.abs(S/d.z):1e9;
  let tx=d.x?((x+(sx>0))*S-o.x)/d.x:1e9,tz=d.z?((z+(sz>0))*S-o.z)/d.z:1e9;
  for(let n=0;n<300;n++){for(const id of this.cells.get(x*10000+z)||[]){const t=this.get(id);if(ray.intersectTriangle(t.a,t.b,t.c,false,q)){const L=q.distanceTo(o);if(L<best){best=L;id0=id;pos=q.clone()}}}
   if(best<=Math.min(tx,tz)||Math.min(tx,tz)>400)break;if(tx<tz){tx+=dx;x+=sx}else{tz+=dz;z+=sz}}
  return id0<0?false:{distance:best,position:pos,triangle:this.get(id0).clone()}}
}
const world=new Grid();
new GLTFLoader().load('map/scene.gltf',g=>{const m=g.scene;m.updateMatrixWorld(true);const drop=[],mats=new Set();
 m.traverse(o=>{if(!o.isMesh)return;if(new T.Box3().setFromObject(o).getSize(V()).x>1000)drop.push(o);else{o.castShadow=o.receiveShadow=true;o.material.side=T.DoubleSide;mats.add(o.material)}});
 drop.forEach(o=>o.removeFromParent());mats.forEach(texture);scene.add(m);world.fromGraphNode(m);$('play').disabled=false;$('play').textContent='Join match'},
 e=>$('play').textContent='Loading map… please wait',e=>$('play').textContent='Map failed: '+e.message);
const ray=(o,d)=>world.rayIntersect(new T.Ray(o,d));
function spawn(team){for(let i=0;i<40;i++){const x=rnd(45,90),z=team?rnd(-108,-90):rnd(-26,-12),h=ray(V(x,40,z),V(0,-1,0));if(h&&h.position.y<.5)return V(x,h.position.y+.1,z)}return V(68,12,team?-100:-18)}
const body=()=>({pos:V(68,1,-20),vel:V(),ground:false,yaw:0,pitch:0,st:0,cool:0,net:null});
const P=[...Array(8)].map(body),info=[...Array(8)].map((_,i)=>({name:'Bot'+(i+1),hp:100,k:0,d:0,bot:1}));
const H=[1.7,1.15,.55],cap=new Capsule(),R0=.35;
function physics(b,wx,wz,dt){const a=b.ground?12:2;b.vel.x+=(wx-b.vel.x)*Math.min(1,a*dt);b.vel.z+=(wz-b.vel.z)*Math.min(1,a*dt);b.vel.y-=18*dt;
 cap.radius=R0;cap.start.copy(b.pos).y+=R0;cap.end.copy(b.pos).y+=Math.max(R0,H[b.st]-R0);cap.translate(b.vel.clone().multiplyScalar(dt));b.ground=false;
 for(let i=0;i<3;i++){const c=world.capsuleIntersect(cap);if(!c)break;if(c.normal.y>.5){b.ground=true;if(b.vel.y<0)b.vel.y=0}else b.vel.addScaledVector(c.normal,-Math.min(0,c.normal.dot(b.vel)));cap.translate(c.normal.multiplyScalar(c.depth))}
 b.pos.copy(cap.start).y-=R0;if(b.pos.y<-10){b.pos.copy(spawn(0));b.vel.set(0,0,0)}}
const models=P.map((_,i)=>{const g=new T.Group(),M=c=>new T.MeshStandardMaterial({color:c,roughness:.7});
 const part=(geo,c,x,y,z)=>{const o=new T.Mesh(geo,M(c));o.position.set(x,y,z);o.castShadow=true;g.add(o)};
 const col=i<4?0x2f6fd0:0xc0392b;part(new T.BoxGeometry(.55,.65,.3),col,0,1.15,0);part(new T.SphereGeometry(.17),0xd9a679,0,1.66,0);part(new T.SphereGeometry(.2,16,8,0,7,0,1.6),0x3d4a2a,0,1.7,0);
 for(const x of[-.15,.15])part(new T.BoxGeometry(.2,.82,.22),0x333b2e,x,.41,0);part(new T.BoxGeometry(.08,.12,.9),0x151515,.2,1.2,-.4);scene.add(g);return g});
// name, damage, seconds per shot, magazine, reload, spread, recoil
const W=[['AR 5.56',22,.09,30,2.1,.012,.008],['AK 7.62',28,.1,30,2.5,.018,.014],['SMG .45',17,.075,30,1.8,.02,.005],['Sniper',95,1.3,5,3,.002,.05]];
let ws,me=-1,host=-1,gun=0,ammo=30,reload=0,nades=2,aim=false,fire=false,score=[0,0],left=600,over=0,ping=0,dirty=true;
let actx;function sound(dist,f=120){if(!actx)return;const n=actx.sampleRate*.12,b=actx.createBuffer(1,n,actx.sampleRate),d=b.getChannelData(0);for(let i=0;i<n;i++)d[i]=(Math.random()*2-1)*(1-i/n)**4;
 const s=actx.createBufferSource(),g=actx.createGain(),l=actx.createBiquadFilter();s.buffer=b;l.frequency.value=f*25;g.gain.value=+$('vol').value/(1+dist*.08);s.connect(l).connect(g).connect(actx.destination);s.start()}
const send=m=>ws&&ws.readyState==1&&ws.send(m);
function respawn(i){P[i].pos.copy(spawn(i/4|0));P[i].vel.set(0,0,0);P[i].yaw=i<4?0:Math.PI;if(i==me){ammo=W[gun][3];nades=2;reload=0}}
addEventListener('error',e=>$('top').textContent='Error: '+e.message+' (line '+e.lineno+')');
function join(){$('top').textContent='Connecting to server…';ws=new WebSocket('wss://'+location.host+'/ws');ws.onopen=()=>send(`J ${$('name').value.replace(/\W/g,'')||'Player'} ${$('team').value}`);
 ws.onclose=()=>{$('top').textContent='Disconnected: reload the page';me=-1};
 ws.onmessage=e=>{const a=e.data.split(' '),t=a[0];
  if(t=='W'){me=+a[1];respawn(me)}
  if(t=='R'){score=[a[1],a[2]];left=+a[3];over=+a[4];const h=+a[5],was=host;host=h;a.slice(6).forEach((s,i)=>{const[n,hp,k,d,bot]=s.split(',');Object.assign(info[i],{name:n,hp:+hp,k:+k,d:+d,bot:+bot})});
   if(h==me&&was!=me)P.forEach((_,i)=>info[i].bot&&respawn(i))}
  if(t=='P'){const b=P[+a[1]];b.net=V(+a[2],+a[3],+a[4]);b.yaw=+a[5];b.st=+a[6]}
  if(t=='G')throwNade(+a[1],V(+a[2],+a[3],+a[4]),V(+a[5],+a[6],+a[7]));
  if(t=='K'){const d=document.createElement('div');d.textContent=info[a[1]].name+' ✖ '+info[a[2]].name;$('feed').append(d);setTimeout(()=>d.remove(),4000)}
  if(t=='D'&&(+a[1]==me||(host==me&&info[a[1]].bot)))respawn(+a[1]);
  if(t=='N')P.forEach((_,i)=>(i==me||(host==me&&info[i].bot))&&respawn(i));
  if(t=='T')ping=performance.now()-a[1]|0}}
// nearest enemy hit along a ray, blocked by walls
function shoot(s,o,d,dmg){const w=ray(o,d);let best=w?w.distance:300,v=-1,head=false;const r=new T.Ray(o,d),q=V();
 P.forEach((b,i)=>{if((i/4|0)==(s/4|0)||info[i].hp<=0)return;const h=H[b.st];for(const[y,rad,hd]of[[h-.1,.2,true],[h*.65,.38,false],[h*.3,.3,false]]){
  const c=b.pos.clone();c.y+=y;if(r.intersectSphere(new T.Sphere(c,rad),q)){const L=q.distanceTo(o);if(L<best){best=L;v=i;head=hd}}}});
 if(v>=0){send(`H ${s} ${v} ${Math.round(dmg*(head?2.3:1))}`);if(s==me){$('x').textContent='✖';setTimeout(()=>$('x').textContent='+',90)}}}
const nadeList=[];function throwNade(owner,p,v){const m=new T.Mesh(new T.SphereGeometry(.12),new T.MeshStandardMaterial({color:0x2e4020}));m.position.copy(p);scene.add(m);nadeList.push({owner,m,v,t:3})}
function nade(){if(me<0||nades<1||info[me].hp<=0)return;nades--;const p=cam.position.clone(),v=cam.getWorldDirection(V()).multiplyScalar(18);v.y+=3;throwNade(me,p,v.clone());send(`G ${me} ${p.toArray()} ${v.toArray()}`.replace(/,/g,' '))}
const doReload=()=>{if(!reload&&ammo<W[gun][3])reload=W[gun][4]},setGun=i=>{gun=i;$('gun').value=i;ammo=W[i][3];reload=W[i][4]/2;aim=false};
const stance=s=>{if(me>=0)P[me].st=P[me].st==s?0:s},jump=()=>{const b=P[me];if(b&&b.ground){if(b.st)b.st=0;else b.vel.y=6.2}};
function look(dx,dy){if(me<0)return;const b=P[me],s=+$('sens').value*(aim?+$('ads').value*(gun==3?.35:.8):1);b.yaw-=dx*.0025*s;b.pitch=T.MathUtils.clamp(b.pitch-dy*.0025*s*($('inv').checked?-1:1),-1.5,1.5)}
const K={};addEventListener('keydown',e=>{K[e.code]=1;if(e.code=='Tab'){e.preventDefault();board(true)}if(e.repeat)return;
 ({Space:jump,KeyC:()=>stance(1),KeyZ:()=>stance(2),KeyR:doReload,KeyG:nade})[e.code]?.();if(/^Digit[1-4]$/.test(e.code))setGun(e.code[5]-1)});
addEventListener('keyup',e=>{K[e.code]=0;if(e.code=='Tab')$('board').hidden=true});
const cvs=R.domElement;cvs.onmousedown=e=>{if(!document.pointerLockElement)return cvs.requestPointerLock?.();if(e.button==2)aim=!aim;else fire=true};
addEventListener('mouseup',()=>fire=false);addEventListener('contextmenu',e=>e.preventDefault());addEventListener('mousemove',e=>document.pointerLockElement&&look(e.movementX,e.movementY));
// touch: left stick moves, drag elsewhere looks (the fire button also drags)
let move={x:0,y:0};const touches={};
function drag(el){el.addEventListener('pointerdown',e=>{if(e.pointerType=='mouse')return;el.setPointerCapture(e.pointerId);touches[e.pointerId]=[e.clientX,e.clientY]});
 el.addEventListener('pointermove',e=>{const t=touches[e.pointerId];if(t){look((e.clientX-t[0])*2,(e.clientY-t[1])*2);touches[e.pointerId]=[e.clientX,e.clientY]}});
 for(const n of['pointerup','pointercancel'])el.addEventListener(n,e=>delete touches[e.pointerId])}
drag(cvs);
if('ontouchstart'in window){const st=document.createElement('div');st.id='stick';$('touch').append(st);
 st.onpointerdown=st.onpointermove=e=>{if(e.buttons){st.setPointerCapture(e.pointerId);const r=st.getBoundingClientRect();move={x:T.MathUtils.clamp((e.clientX-r.x)/60-1,-1,1),y:T.MathUtils.clamp((e.clientY-r.y)/60-1,-1,1)}}};
 st.onpointerup=st.onpointercancel=()=>move={x:0,y:0};
 [['FIRE',20,90,()=>fire=true,()=>fire=false],['AIM',90,150,()=>aim=!aim],['JUMP',20,20],['CROUCH',90,20,()=>stance(1)],['PRONE',160,20,()=>stance(2)],['RELOAD',160,90,doReload],['NADE',20,170,nade],['GUN',90,220,()=>setGun((gun+1)%4)]].forEach(([n,r,bt,on=jump,off])=>{
  const b=document.createElement('button');b.className='t';b.textContent=n;b.style.cssText=`right:${r}px;bottom:${bt}px`;b.addEventListener('pointerdown',on);if(off){drag(b);b.addEventListener('pointerup',off);b.addEventListener('pointercancel',off)}$('touch').append(b)})}
let last=null;const q=new T.Quaternion(),fix=new T.Quaternion(-Math.SQRT1_2,0,0,Math.SQRT1_2),eu=new T.Euler();
addEventListener('deviceorientation',e=>{if(!$('gyro').checked||e.alpha==null||me<0){last=null;return}const r=T.MathUtils.degToRad;
 eu.set(r(e.beta),r(e.alpha),-r(e.gamma),'YXZ');q.setFromEuler(eu).multiply(fix).multiply(new T.Quaternion().setFromAxisAngle(V(0,0,1),-r(screen.orientation?.angle||0)));
 const f=V(0,0,-1).applyQuaternion(q),now=[Math.atan2(-f.x,-f.z),Math.asin(f.y)];
 if(last){let dy=now[0]-last[0];dy=Math.atan2(Math.sin(dy),Math.cos(dy));const b=P[me],s=+$('gs').value;b.yaw+=dy*s;b.pitch=T.MathUtils.clamp(b.pitch+(now[1]-last[1])*s*($('inv').checked?-1:1),-1.5,1.5)}last=now});
function board(on){$('board').hidden=!on;if(on)$('board').innerHTML='<table><tr><td>Player<td>Team<td>Kills<td>Deaths'+info.map((p,i)=>`<tr><td>${p.name}<td>${i<4?'Blue':'Red'}<td>${p.k}<td>${p.d}`).join('')+'</table>'}
$('top').onclick=()=>board($('board').hidden);$('board').onclick=()=>$('board').hidden=true;
let comp,bloom;function quality(){const g=+$('gfx').value;R.setPixelRatio(Math.min(devicePixelRatio,[1,1.5,2][g]));R.setSize(innerWidth,innerHeight);R.shadowMap.enabled=g>0;sun.castShadow=g>0;cam.aspect=innerWidth/innerHeight;
 comp=new EffectComposer(R);comp.addPass(new RenderPass(scene,cam));bloom=new UnrealBloomPass(new T.Vector2(innerWidth,innerHeight),.2,.4,.95);bloom.enabled=g==2;comp.addPass(bloom);comp.addPass(new OutputPass())}
quality();addEventListener('resize',quality);
$('gear').onclick=()=>{$('menu').hidden=false;document.exitPointerLock?.()};
$('play').onclick=()=>{actx??=new AudioContext();if($('gyro').checked)window.DeviceOrientationEvent?.requestPermission?.();$('menu').hidden=true;quality();if(+$('gun').value!=gun)setGun(+$('gun').value);
 if(me<0)join();document.documentElement.requestFullscreen?.().then(()=>screen.orientation.lock?.('landscape')).catch(()=>{});$('play').textContent='Resume'};
function bot(i,dt){const b=P[i],eye=b.pos.clone();eye.y+=1.5;let tgt=null,D=1e9;
 P.forEach((o,j)=>{if((j/4|0)!=(i/4|0)&&info[j].hp>0){const d=o.pos.distanceTo(b.pos);if(d<D){D=d;tgt=o}}});if(!tgt)return;
 const dir=tgt.pos.clone().setY(tgt.pos.y+H[tgt.st]*.65).sub(eye).normalize(),w=ray(eye,dir),see=D<70&&(!w||w.distance>D);
 b.turn=(b.turn||0)-dt;if(b.turn<0){b.turn=rnd(.5,2);b.off=see?rnd(-1.6,1.6):rnd(-.7,.7)}
 b.yaw=Math.atan2(-dir.x,-dir.z);const h=b.yaw+b.off,sp=see&&D<15?1.5:3.5;
 physics(b,-Math.sin(h)*sp,-Math.cos(h)*sp,dt);if(b.ground&&Math.hypot(b.vel.x,b.vel.z)<1){b.vel.y=6;b.off=rnd(-2.5,2.5)}
 b.seen=see?(b.seen||0)+dt:0;b.cool-=dt;if(b.seen>.6&&b.cool<0){b.cool=rnd(.25,.7);dir.x+=rnd(-.04,.04);dir.y+=rnd(-.03,.03);dir.z+=rnd(-.04,.04);shoot(i,eye,dir.normalize(),14);sound(b.pos.distanceTo(cam.position))}}
const clock=new T.Clock();let acc=0,pt=0;
R.setAnimationLoop(()=>{const dt=Math.min(clock.getDelta(),.05);
 if(me>=0){const b=P[me],alive=info[me].hp>0,w=W[gun];
  if(alive&&!over){const f=(K.KeyS?1:0)-(K.KeyW?1:0)+move.y,s=(K.KeyD?1:0)-(K.KeyA?1:0)+move.x,len=Math.max(1,Math.hypot(f,s));
   const sp=(b.st==2?1:b.st==1?2.4:aim?2.8:K.ShiftLeft||move.y<-.9?6.5:4.6)/len,sn=Math.sin(b.yaw),cs=Math.cos(b.yaw);
   for(let i=0;i<2;i++)physics(b,(s*cs+f*sn)*sp,(f*cs-s*sn)*sp,dt/2);
   if(reload){reload-=dt;if(reload<=0){reload=0;ammo=w[3]}}
   b.cool-=dt;if(fire&&b.cool<=0&&!reload){if(!ammo)doReload();else{ammo--;b.cool=w[2];if(gun==3)fire=false;
     const d=cam.getWorldDirection(V()),sprd=w[5]*(aim?.25:1)*(b.ground?1+Math.hypot(b.vel.x,b.vel.z)*.2:3)*(b.st?.6:1);d.x+=rnd(-sprd,sprd);d.y+=rnd(-sprd,sprd);d.z+=rnd(-sprd,sprd);
     shoot(me,cam.position.clone(),d.normalize(),w[1]);sound(0);b.pitch+=w[6]*(b.st?.6:1);b.yaw+=rnd(-.4,.4)*w[6]}}}
  cam.position.copy(b.pos).y+=alive?H[b.st]-.1:.3;cam.rotation.set(b.pitch,b.yaw,0);
  const fov=aim?(gun==3?20:50):+$('fov').value;cam.fov+=(fov-cam.fov)*Math.min(1,dt*12);cam.updateProjectionMatrix();
  if(host==me&&!over)P.forEach((_,i)=>info[i].bot&&info[i].hp>0&&bot(i,dt));
  acc+=dt;if(acc>.033){acc=0;P.forEach((o,i)=>(i==me||(host==me&&info[i].bot))&&send(`P ${i} ${o.pos.x.toFixed(2)} ${o.pos.y.toFixed(2)} ${o.pos.z.toFixed(2)} ${o.yaw.toFixed(2)} ${o.st}`))}
  pt+=dt;if(pt>1){pt=0;send('T '+performance.now())}
  $('top').textContent=over?`${+score[0]==+score[1]?'DRAW':+score[0]>+score[1]?'BLUE WINS':'RED WINS'} ${score[0]} : ${score[1]}`:`BLUE ${score[0]}  |  ${left/60|0}:${String(left%60).padStart(2,'0')}  |  ${score[1]} RED  ·  ${ping} ms`;
  $('hp').textContent=alive?`HP ${info[me].hp}  ·  ${w[0]} ${reload?'reloading':ammo+'/'+w[3]}  ·  nades ${nades}`:'Knocked out: respawning…';}
 else{cam.position.set(68,45,20);cam.lookAt(68,0,-60)}
 for(let i=nadeList.length;i--;){const n=nadeList[i];n.t-=dt;n.v.y-=14*dt;const step=n.v.length()*dt,d=n.v.clone().normalize(),h=ray(n.m.position,d);
  if(h&&h.distance<step+.12){const nm=h.triangle.getNormal(V());n.v.reflect(nm).multiplyScalar(.45)}else n.m.position.addScaledVector(n.v,dt);
  if(n.t<=0){const p=n.m.position;sound(p.distanceTo(cam.position),30);if(n.owner==me)P.forEach((o,j)=>{const c=o.pos.clone();c.y+=1;const L=c.distanceTo(p),dir=c.sub(p).normalize(),w=ray(p,dir);if((j/4|0)!=(me/4|0)&&L<7&&(!w||w.distance>L))send(`H ${me} ${j} ${Math.round(120*(1-L/7))}`)});scene.remove(n.m);nadeList.splice(i,1)}}
 P.forEach((b,i)=>{const m=models[i];if(b.net&&i!=me&&!(host==me&&info[i].bot))b.pos.lerp(b.net,Math.min(1,dt*18));
  m.visible=me>=0&&i!=me&&info[i].hp>0;m.position.copy(b.pos);m.rotation.y=b.yaw;m.scale.y=H[b.st]/1.7});
 comp.render()});
