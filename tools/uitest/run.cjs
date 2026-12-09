const http=require('http'),fs=require('fs'),path=require('path');
const {JSDOM,VirtualConsole}=require('jsdom');
const ROOT=path.resolve(__dirname,'../../app/assets');
// Mirrors the APK: app/src/main/assets is merged over app/assets at build time.
const SRC=path.resolve(__dirname,'../../app/src/main/assets');
const ROOTS=[ROOT,SRC];
const MIME={'.html':'text/html','.css':'text/css','.js':'application/javascript','.woff2':'font/woff2','.vrm':'application/octet-stream','.glb':'model/gltf-binary'};
const server=http.createServer((req,res)=>{let p=decodeURIComponent(req.url.split('?')[0]);if(p==='/')p='/index.html';let f=null;for(const r of ROOTS){const c=path.join(r,p);if(c.startsWith(r)&&fs.existsSync(c)){f=c;break;}}if(!f){res.writeHead(404);res.end();return;}res.writeHead(200,{'Content-Type':MIME[path.extname(f)]||'text/plain'});fs.createReadStream(f).pipe(res);});
const errors=[];
server.listen(0,'127.0.0.1',async()=>{
 const vc=new VirtualConsole();
 vc.on('jsdomError',e=>errors.push('jsdom: '+e.message));
 vc.on('error',(...a)=>errors.push('error: '+a.join(' ')));
 const dom=await JSDOM.fromURL('http://127.0.0.1:'+server.address().port+'/index.html',{
  runScripts:'dangerously',resources:'usable',pretendToBeVisual:true,virtualConsole:vc,
  beforeParse(win){
   const g={addColorStop(){}};
   win.HTMLCanvasElement.prototype.getContext=()=>new Proxy({},{get:(t,k)=>(k==='createRadialGradient'||k==='createLinearGradient')?()=>g:()=>{}});
   win.speechSynthesis={getVoices:()=>[{name:'Test',lang:'en-GB'}],cancel(){},speak(){}};
   win.SpeechSynthesisUtterance=function(t){this.text=t;};
   win.SpeechRecognition=function(){this.start=()=>{};this.stop=()=>{};this.abort=()=>{};};
   win.webkitSpeechRecognition=win.SpeechRecognition;
   win.AudioContext=function(){return {currentTime:0,state:'running',destination:{},resume(){},createOscillator:()=>({connect(){},start(){},stop(){},frequency:{value:0,exponentialRampToValueAtTime(){}}}),createGain:()=>({connect(){},gain:{value:0,linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}}})};};
   win.matchMedia=()=>({matches:false,addListener(){},removeListener(){}});
  }
 });
 const w=dom.window,wait=ms=>new Promise(r=>setTimeout(r,ms));
 await wait(4000);
 const out={errors,title:w.document.title,boot:w.document.getElementById('boot').className,onboard:w.document.getElementById('onboard').hidden,state:w.document.getElementById('stateText').textContent,suggestions:w.document.querySelectorAll('#suggest button').length,providers:w.document.querySelectorAll('.provider').length,clock:w.document.getElementById('clock').textContent,native:w.EvoxaBridge.native};
 w.document.getElementById('onbStart').click();
 await wait(200);
 w.document.getElementById('input').value='what time is it';
 w.document.getElementById('btnSend').click();
 await wait(1500);
 out.after={msgs:w.document.querySelectorAll('#messages .msg').length,last:(w.document.querySelector('.msg.bot .bubble')||{}).textContent,state:w.document.getElementById('stateText').textContent,errors:errors.length};
 console.log(JSON.stringify(out,null,2));
 process.exit(0);
});
