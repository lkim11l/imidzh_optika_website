import test from 'node:test';
import assert from 'node:assert/strict';
import {createAnalytics, sanitizeAnalyticsURL} from '../dist/assets/analytics.js';
import {createSalonAdVisit} from '../dist/assets/data/salon-ad-visit.js';

const landing = entry => 'https://optikim.ru/?utm_source=yandex&utm_medium=cpc&utm_campaign=prescription_visit&utm_content='+entry;
const vision = 'https://optikim.ru/proverka-zreniya';
function fixture() {
  const stored = new Map();
  const window = {
    navigationType: 'navigate',
    history: {state: null, replaceState(value) { this.state = value; }},
    sessionStorage: {
      getItem: key => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
      removeItem: key => stored.delete(key)
    },
    performance: {getEntriesByType: () => [{type: window.navigationType}]}
  };
  return {window, analytics: () => createAnalytics({mode:'dry-run', window})};
}
test('passes only exact, unique approved salon campaign labels in hits', () => {
  for (const group of ['recipe','local']) {
    assert.equal(sanitizeAnalyticsURL(landing(group)+'&utm_term=PRIVATE&name=PRIVATE#store'),landing(group));
  }
  for (const url of [
    landing('unknown'), landing('recipe').replace('utm_source=yandex','utm_source=google'),
    landing('local').replace('utm_medium=cpc','utm_medium=maps'),
    landing('local').replace('utm_campaign=prescription_visit','utm_campaign=other'),
    landing('local')+'&utm_content=recipe', landing('local')+'&utm_medium=cpc',
    landing('recipe').replace('/?', '/proverka-zreniya?')
  ]) assert.doesNotMatch(sanitizeAnalyticsURL(url),/prescription_visit|utm_content|PRIVATE/);
});
test('attributes both contact types to the entrance and sends a single accepted adult request alongside the existing goal', () => {
  for (const entry of ['recipe','local']) {
    const {analytics} = fixture();
    const api = analytics();
    api.navigate(landing(entry)+'#store');
    api.trackSalonAdAction('phone');api.trackSalonAdAction('route');
    assert.equal(api.trackSalonAdAction('unknown'),false);
    api.navigate(vision);
    assert.equal(api.bookingSuccess('vision_check',{accepted:false,requestId:'a'}),false);
    api.bookingSuccess('progressive',{accepted:true,requestId:'other'});
    const receipt={accepted:true,requestId:'unique-request'};
    api.bookingSuccess('vision_check',receipt);api.bookingSuccess('vision_check',receipt);
    const goals=api.getEvents().filter(e=>e.type==='goal').map(e=>[e.name,e.params]);
    assert.deepEqual(goals,[
      ['salon_ad_phone',{ad_entry:entry}],['salon_ad_route',{ad_entry:entry}],
      ['booking_success',{event:'booking_success',direction:'progressive'}],
      ['booking_success',{event:'booking_success',direction:'vision_check'}],
      ['salon_ad_vision_request',{ad_entry:entry}]
    ]);
    assert.doesNotMatch(JSON.stringify(api.getEvents()),/unique-request/);
    assert.equal(api.getEvents().find(e=>e.type==='pageview'&&e.url===vision)?.params.ad_entry,entry);
  }
});
test('preserves a marked vision page on reload, but a new direct visit and unrelated campaign clear attribution', () => {
  const {window,analytics}=fixture();
  const first=analytics();
  first.navigate(landing('recipe'));
  window.history.state={};first.navigate(vision);
  window.navigationType='reload';
  const refreshed=analytics();refreshed.navigate(vision);
  assert.equal(refreshed.bookingSuccess('vision_check',{accepted:true,requestId:'r'}),true);
  assert.equal(refreshed.getEvents().at(-1).name,'salon_ad_vision_request');
  window.navigationType='navigate';
  const direct=analytics();direct.navigate(vision);direct.bookingSuccess('vision_check',{accepted:true,requestId:'s'});
  assert.deepEqual(direct.getEvents().filter(e=>e.type==='goal').map(e=>e.name),['booking_success']);
  direct.navigate(landing('local'));direct.navigate('https://optikim.ru/?utm_campaign=other');
  assert.equal(direct.trackSalonAdAction('phone'),false);
});
test('new group on the same route changes the page hit and action source, history does not resurrect an unrelated source', () => {
  const {window,analytics}=fixture();const api=analytics();
  api.navigate(landing('recipe'));const recipeState=window.history.state;
  api.navigate(landing('local'));api.navigate(landing('local')+'#optika-ryadom');
  api.trackSalonAdAction('phone');
  assert.deepEqual(api.getEvents().map(e=>e.params.ad_entry),['recipe','local','local']);
  window.history.state=recipeState;api.navigate(landing('recipe'),{historyTraversal:true});
  assert.equal(api.trackSalonAdAction('phone'),false);
  window.navigationType='back_forward';window.history.state={};
  const previous=analytics();previous.navigate(vision);
  assert.equal(previous.trackSalonAdAction('route'),false);
});
test('expired attribution is discarded including when reloading a tagged URL', t => {
  t.mock.timers.enable({apis:['Date'],now:1000});
  const {window}=fixture();let visit=createSalonAdVisit(window);
  assert.equal(visit.navigate(new URL(landing('local'))),'local');
  t.mock.timers.tick(30*60*1000);
  window.navigationType='reload';visit=createSalonAdVisit(window);
  assert.equal(visit.navigate(new URL(landing('local'))),null);
  assert.equal(visit.touch(),null);
});
