'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const code = fs.readFileSync(require.resolve('../api/govee.js'),'utf8');
const pairing = 'a-long-local-test-pairing-code';
const deviceId = 'test-fixture';
const range = (type,instance,min,max)=>({type:'devices.capabilities.'+type,instance,parameters:{range:{min,max}}});
const device = {
  sku:'H60A1',device:deviceId,deviceName:'Ceiling',
  capabilities:[
    range('color_setting','colorRgb',0,0xffffff),
    range('color_setting','colorTemperatureK',2700,6500),
    range('range','brightness',0,100),
    {type:'devices.capabilities.on_off',instance:'powerSwitch',parameters:{options:[{value:0},{value:1}]}}
  ]
};

function setup({fixtures=[device],status=200}={}){
  const commands=[];
  let discoveries=0;
  const ctx={require,module:{exports:null},AbortSignal,
    process:{env:{ALBUM_GLOW_PAIRING_CODE:pairing,GOVEE_API_KEY:'server-only',GOVEE_DEVICE_ID:deviceId}},
    fetch:async(url,options)=>{
      assert.equal(options.headers['Govee-API-Key'],'server-only');
      if(url.endsWith('/user/devices')){
        discoveries++;
        return {ok:true,json:async()=>({code:200,data:fixtures})};
      }
      assert.match(url,/\/device\/control$/);
      commands.push(JSON.parse(options.body).payload);
      return {ok:status===200,status,headers:{get:()=> '120'},json:async()=>({code:status})};
    }};
  vm.runInNewContext(code,ctx);
  async function request(body,token=pairing){
    const res={headers:{},setHeader(key,value){this.headers[key]=value},status(value){this.statusCode=value;return this},json(value){this.body=value;return this}};
    return ctx.module.exports({method:body?'POST':'GET',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body},res);
  }
  return {commands,request,discoveries:()=>discoveries};
}

test('Govee API requires pairing and exposes capabilities for only the configured H60A1',async()=>{
  const h=setup({fixtures:[{...device,device:'other'},device]});
  assert.equal((await h.request(null,'incorrect')).statusCode,401);
  assert.equal(h.discoveries(),0);
  const result=await h.request();
  assert.equal(result.statusCode,200);
  assert.deepEqual(JSON.parse(JSON.stringify(result.body)),{name:'Ceiling',temperature:{min:2700,max:6500},brightness:{min:1,max:100}});
  assert.equal(result.headers['Cache-Control'],'no-store');
  assert.deepEqual(h.commands,[]);
  assert.equal((await setup({fixtures:[{...device,sku:'H60A0'}]}).request()).statusCode,404);
  assert.equal((await setup({fixtures:[{...device,capabilities:[]}]}).request()).statusCode,409);
});

test('Govee API sends On and native white and rejects off, black, zero brightness, and other devices',async()=>{
  const h=setup();
  for(const body of [{on:false},{mode:'off'},{mode:'color',value:0},{brightness:0},{mode:'white',value:9000},{on:true,device:'other'},{powerSwitch:0}]){
    assert.equal((await h.request(body)).statusCode,400);
  }
  assert.equal(h.commands.length,0);
  assert.equal((await h.request({on:true,mode:'white',value:4000,brightness:50})).statusCode,200);
  assert.equal((await h.request({mode:'color',value:0xff0000})).statusCode,200);
  assert.equal(h.discoveries(),1);
  assert.ok(h.commands.every(command=>command.device===deviceId && command.sku==='H60A1'));
  assert.deepEqual(h.commands.map(({capability})=>[capability.instance,capability.value]),[
    ['powerSwitch',1],['colorTemperatureK',4000],['brightness',50],['colorRgb',0xff0000]
  ]);
});

test('Govee API preserves a provider cooldown and stops the remaining writes',async()=>{
  const h=setup({status:429});
  const result=await h.request({on:true,mode:'white',value:4000});
  assert.equal(result.statusCode,429);
  assert.equal(result.headers['Retry-After'],'120');
  assert.equal(h.commands.length,1);
});
