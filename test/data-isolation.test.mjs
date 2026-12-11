import test from 'node:test';
import assert from 'node:assert/strict';
import {createApplication} from './support/test-application.mjs';
import {Net} from './support/demo-net.mjs';
import {NavigationControl} from '../src/control/navigation.mjs';
import {CommandOffers} from '../src/infrastructure/runtime.mjs';

test('FEED owns detached immutable provider contexts, metadata and collection snapshots',async()=>{
  const row={id:'VID1',kind:'video',title:'Title',collectionContext:{params:'original'},images:['https://example.com/a.jpg']};
  class Probe extends Net{
    async request(source,operation,value,signal){
      if(value?.context?.kind==='home'&&operation==='collection')return {rows:[row],continuation:{value:'next'}};
      return super.request(source,operation,value,signal);
    }
  }
  const app=await createApplication({getItem:()=>null,setItem(){}},new Probe());
  try{
    row.collectionContext.params='changed outside';row.images.push('https://example.com/b.jpg');
    assert.equal(app.feed.items()[0].collectionContext.params,'original');
    assert.deepEqual(app.feed.metadata('VID1').images,['https://example.com/a.jpg']);
    assert.throws(()=>{app.feed.items()[0].collectionContext.params='changed';},TypeError);
    assert.throws(()=>{app.feed.metadata('VID1').images.push('changed');},TypeError);
    assert.throws(()=>{app.feed.collection().continuation.value='changed';},TypeError);
    const play=app.control.snapshot().commands.find(c=>c.action==='PLAY');
    assert.throws(()=>{play.recipients[0].parameters.collectionContext.params='changed';},TypeError);
    assert.equal((await app.control.activate(play)).accepted,true);
    const published=app.feed.collection();
    assert.equal(published.requestContext.providerContext.params,'original');
    assert.throws(()=>{published.requestContext.providerContext.params='changed';},TypeError);
    assert.equal(app.feed.collection().requestContext.providerContext.params,'original');
    assert.throws(()=>{app.media.session.id='changed';},TypeError);
    assert.equal(app.media.session.id,'VID1');
    app.supervisor.record('FEED',Error('probe'),{details:{value:1}});
    assert.throws(()=>{app.supervisor.errors.at(-1).details.value=2;},TypeError);
    assert.equal(app.supervisor.errors.at(-1).details.value,1);
  }finally{app.media.detachSurface();await app.supervisor.dispose();}
});

test('command publication preserves descriptor identity but freezes nested parameters and binding',()=>{
  const commandOffers=new CommandOffers();
  const offer={group:'PANEL',action:'RUN',recipients:[{target:'TARGET',parameters:{nested:{value:1}}}],binding:{revision:1}};
  let publication;
  commandOffers.subscribe(source=>publication=source);
  commandOffers.publish([offer]);
  assert.equal(publication[0],offer);
  assert.throws(()=>publication.push(offer),TypeError);
  assert.throws(()=>{offer.recipients[0].parameters.nested.value=2;},TypeError);
  const control=new NavigationControl('HOME');
  control.bindTarget('TARGET',()=>({accepted:true}));
  control.publish('PANEL',publication);
  const command=control.snapshot().commands[0];
  assert.throws(()=>{command.binding.revision=2;},TypeError);
  assert.throws(()=>{command.recipients[0].parameters.nested.value=2;},TypeError);
  assert.equal(command.recipients[0].parameters.nested.value,1);
  control.publish('PANEL',publication);
  assert.equal(control.snapshot().commands[0],command);
});
