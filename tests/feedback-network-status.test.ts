import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { feedbackCapsuleState, type FeedbackDelivery } from '../shared/feedback';
import { FeedbackNetworkStatus, FeedbackPanel } from '../src/views/FeedbackPanel';

const delivery = (company: boolean, online: boolean, checkedAt = '2026-11-25T06:21:00.000Z'): Pick<FeedbackDelivery, 'company' | 'online' | 'checkedAt'> =>
  ({ company, online, checkedAt });

function markup(props: { checking: boolean; error?: string; delivery?: Pick<FeedbackDelivery, 'company' | 'online' | 'checkedAt'> }): string {
  return renderToStaticMarkup(createElement(FeedbackNetworkStatus, { checking: props.checking, error: props.error ?? '', delivery: props.delivery }));
}

test('capsule state stays in progress until a check concludes, then follows each probe independently', () => {
  assert.equal(feedbackCapsuleState(true, false, true), 'checking');
  assert.equal(feedbackCapsuleState(true, true, false), 'checking');
  assert.equal(feedbackCapsuleState(false, true, true), 'unconfirmed');
  assert.equal(feedbackCapsuleState(false, false, undefined), 'unconfirmed');
  assert.equal(feedbackCapsuleState(false, false, false), 'unconfirmed');
  assert.equal(feedbackCapsuleState(false, false, true), 'confirmed');
});

test('one neutral status including accessible text is identical for every reachable route', () => {
  const online = markup({ checking: false, delivery: delivery(false, true) });
  assert.equal(markup({ checking: false, delivery: delivery(true, false) }), online);
  assert.equal(markup({ checking: false, delivery: delivery(true, true) }), online);
  assert.equal(online.match(/feedback-capsule is-confirmed/g)?.length, 1);
  assert.match(online, /反馈通道可用/);
  assert.match(online, /· \d{2}:\d{2}/);
  assert.doesNotMatch(online, /内网|公网|公司网络|WeLink/i);
});

test('pending and failed checks hide stale results, time and raw errors', () => {
  const previous = delivery(true, true);
  const checking = markup({ checking: true, delivery: previous });
  assert.match(checking, /aria-busy="true"/);
  assert.match(checking, /正在检测…/);
  assert.equal(markup({ checking: false }), checking);
  const unavailable = markup({ checking: false, delivery: delivery(false, false) });
  assert.match(unavailable, /is-unconfirmed/);
  assert.match(unavailable, /反馈通道不可用/);
  assert.equal(markup({ checking: false, error: '内网 WeLink', delivery: previous }), unavailable);
  assert.doesNotMatch(checking + unavailable, /内网|公网|公司网络|WeLink|is-confirmed|· /i);
});

test('the initial page waits for detection before presenting a destination or manual handoff', () => {
  const html = renderToStaticMarkup(createElement(FeedbackPanel, {
    api: {
      prepare: async () => { throw new Error('unused'); },
      list: async () => [],
      remove: async () => { throw new Error('unused'); },
      images: async () => [],
      delivery: async () => { throw new Error('unused'); },
      setMode: async () => { throw new Error('unused'); },
      chooseCli: async () => { throw new Error('unused'); }, resetCli: async () => { throw new Error('unused'); },
      installCli: async () => { throw new Error('unused'); }, onCliInstallState: () => () => {},
      checkLogin: async () => ({ phase: 'required' as const, message: '请扫码。' }), login: async () => ({ phase: 'required' as const, message: '请扫码。' }),
      cancelLogin: async () => ({ phase: 'cancelled' as const, message: '已结束。' }), openLoginUrl: async () => {},
      openLoginTerminal: async () => ({ phase: 'external' as const, message: '请在命令行中扫码。' }), onLoginState: () => () => {},
      send: async () => { throw new Error('unused'); },
      refresh: async () => { throw new Error('unused'); },
      export: async () => false,
      copy: async () => {},
      copyWelink: async () => { throw new Error('unused'); },
    },
    product: 'EchoBuddy',
    context: 'settings-feedback',
  }));
  const route = html.slice(html.indexOf('feedback-routing'), html.indexOf('feedback-compose-footer'));
  const controls = route.indexOf('feedback-route-controls');
  const network = route.indexOf('feedback-network');
  assert.ok(controls >= 0 && network > controls);
  assert.match(route, /正在检测…/);
  assert.match(route, /自动选择/);
  assert.doesNotMatch(html, /feedback-destination|仅保存在本机|内网|公网|公司网络|WeLink|intranet|\/health/i);
});
