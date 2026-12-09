// Simulação do Firebase Cloud Messaging para os testes.
export async function isSupported() { return true; }
export function getMessaging(app) { return { type: 'messaging', app }; }
export async function getToken(m, o) {
  if (!o || !o.vapidKey) throw Object.assign(new Error('sem vapidKey'), { code: 'messaging/invalid-vapid-key' });
  return localStorage.getItem('__fake_fcm_token') || 'fcm-token-teste';
}
export function onMessage(m, cb) { window.__fakeFcmMsg = cb; return () => {}; }
