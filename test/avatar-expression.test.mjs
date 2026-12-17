import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const source=await readFile(new URL('../src/avatar-expression.js',import.meta.url),'utf8');
const {createExpressionController,sampleAutoBlink,validateBlinkClock,extrapolateBlinkClock,getLocalBlinkClock}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
function avatar(base=0){const mesh={uuid:'face',morphTargetInfluences:[base]};const controller=createExpressionController(new Map([['happy',[{mesh,index:0,base}]],['sad',[{mesh,index:0,base}]]]));return {mesh,controller};}
test('independent avatars and neutral baseline',()=>{const a=avatar(.2),b=avatar(.2);a.controller.update(1,{expression:'happy',blink:false});b.controller.update(1,{blink:false});assert.ok(a.mesh.morphTargetInfluences[0]>.99);assert.equal(b.mesh.morphTargetInfluences[0],.2);a.controller.update(2,{blink:false});assert.ok(Math.abs(a.mesh.morphTargetInfluences[0]-.2)<1e-8);});
test('overlapping bindings use maximum rather than sum',()=>{const a=avatar();a.controller.update(1,{expression:'happy',face:{sad:1},blink:false});assert.ok(a.mesh.morphTargetInfluences[0]<=1);});

test('seeded blinks are independent of frame rate and late joining',()=>{
  const make=()=>{const mesh={uuid:'eyes',morphTargetInfluences:[0]};return {mesh,controller:createExpressionController(new Map([['blink',[{mesh,index:0,base:0}]]]))};};
  const a=make(),b=make(),seed=12345;
  let count=0;
  for(let ms=0;ms<60000;ms+=17){
    a.controller.update(.017,{blinkClock:[seed,ms]});
    if(ms>=30000){
      b.controller.update(.1,{blinkClock:extrapolateBlinkClock([seed,ms-50],.05)});
      assert.equal(a.mesh.morphTargetInfluences[0],b.mesh.morphTargetInfluences[0]);
      if(a.mesh.morphTargetInfluences[0]>0)count++;
    }
  }
  assert.ok(count>0);
  b.controller.update(.1,{blink:false,blinkClock:[seed,60000]});
  assert.equal(b.mesh.morphTargetInfluences[0],0);
});
test('clock sampling is bounded and reproducible for different seeds',()=>{
  const values=seed=>Array.from({length:1000},(_,i)=>sampleAutoBlink(seed,i*23));
  assert.deepEqual(values(1),values(1));
  assert.notDeepEqual(values(1),values(2));
  assert.ok(values(1).every(x=>x>=0&&x<=1));
  assert.ok(values(1).some(x=>x>0));
  assert.equal(sampleAutoBlink(1,0),0);
  assert.equal(validateBlinkClock([-1,0]),null);
  assert.equal(validateBlinkClock([1,Infinity]),null);
  assert.equal(validateBlinkClock([1,-1]),null);
  assert.deepEqual(validateBlinkClock([0xffffffff,5000]),[0xffffffff,5000]);
  assert.equal(getLocalBlinkClock()[0],getLocalBlinkClock()[0]);
});
test('closed-eye expressions suppress blinking',()=>{
  const mesh={uuid:'eyes',morphTargetInfluences:[0,0,0]};
  const controller=createExpressionController(new Map(['blink','wink','sad'].map((id,index)=>[id,[{mesh,index,base:0}]])));
  const peak=expression=>{
    controller.update(10,{expression,blink:false});
    let max=0;
    for(let ms=0;ms<30000;ms+=17){controller.update(.017,{expression,blinkClock:[1,ms]});max=Math.max(max,mesh.morphTargetInfluences[0]);}
    return max;
  };
  assert.ok(peak('wink')<1e-6);
  assert.ok(Math.abs(peak('sad')-.7)<.05);
  controller.update(10,{expression:'wink',face:{blink:1},blink:false});
  assert.ok(mesh.morphTargetInfluences[0]<1e-6);
});
test('blinks are suppressed while customized eye parts are lowered',()=>{
  const mesh={uuid:'eyes',morphTargetInfluences:[0,0]};
  const controller=createExpressionController(new Map(['blink','eyeSmile'].map((id,index)=>[id,[{mesh,index,base:0}]])));
  let max=0;
  for(let ms=0;ms<30000;ms+=17){controller.update(.017,{expression:'custom',face:{eyeSmile:1},blinkClock:[1,ms]});max=Math.max(max,mesh.morphTargetInfluences[0]);}
  assert.ok(max<1e-6);
  assert.ok(mesh.morphTargetInfluences[1]>.99);
});
