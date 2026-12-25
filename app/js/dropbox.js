/* ============================================================
   Sunshine — Dropbox sync (PKCE OAuth2, no client secret needed)
   Stores one file in the app folder: /sunshine-data.json
   Conflict strategy: last-write-wins per record, by updatedAt.
   ============================================================ */

const Dropbox = (() => {
  const REMOTE_PATH = '/sunshine-data.json';
  const TOKEN_URL = 'https://api.dropboxapi.com/oauth2/token';
  const AUTH_URL = 'https://www.dropbox.com/oauth2/authorize';

  function getAppKey() {
    return (window.SUNSHINE_CONFIG && window.SUNSHINE_CONFIG.dropboxAppKey) || '';
  }

  function b64url(buf) {
    return btoa(String.fromCharCode(...new Uint8Array(buf)))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  async function sha256(str) {
    const data = new TextEncoder().encode(str);
    return crypto.subtle.digest('SHA-256', data);
  }

  function randomString(len) {
    const arr = new Uint8Array(len);
    crypto.getRandomValues(arr);
    return b64url(arr.buffer).slice(0, len);
  }

  async function connect() {
    const appKey = getAppKey();
    if (!appKey) {
      alert('No Dropbox App Key configured yet. Add one in app/config.js to enable sync.');
      return;
    }
    const verifier = randomString(64);
    sessionStorage.setItem('sunshine_pkce_verifier', verifier);
    const challenge = b64url(await sha256(verifier));
    const redirectUri = location.origin + location.pathname;
    const params = new URLSearchParams({
      client_id: appKey,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      token_access_type: 'offline',
      redirect_uri: redirectUri,
    });
    location.href = `${AUTH_URL}?${params.toString()}`;
  }

  async function handleRedirectIfPresent() {
    const url = new URL(location.href);
    const code = url.searchParams.get('code');
    if (!code) return false;
    const verifier = sessionStorage.getItem('sunshine_pkce_verifier');
    const redirectUri = location.origin + location.pathname;
    const appKey = getAppKey();
    const body = new URLSearchParams({
      code, grant_type: 'authorization_code', client_id: appKey,
      redirect_uri: redirectUri, code_verifier: verifier,
    });
    const res = await fetch(TOKEN_URL, { method: 'POST', body });
    if (!res.ok) {
      console.error('Dropbox token exchange failed', await res.text());
      url.searchParams.delete('code');
      history.replaceState({}, '', url.toString());
      return false;
    }
    const data = await res.json();
    await Meta.set('dropbox_access_token', data.access_token);
    await Meta.set('dropbox_refresh_token', data.refresh_token);
    await Meta.set('dropbox_expires_at', Date.now() + (data.expires_in * 1000));
    url.searchParams.delete('code');
    url.searchParams.delete('state');
    history.replaceState({}, '', url.toString());
    return true;
  }

  async function isConnected() {
    return !!(await Meta.get('dropbox_refresh_token'));
  }

  async function disconnect() {
    await Meta.set('dropbox_access_token', null);
    await Meta.set('dropbox_refresh_token', null);
    await Meta.set('dropbox_expires_at', null);
  }

  async function refreshAccessToken() {
    const appKey = getAppKey();
    const refreshToken = await Meta.get('dropbox_refresh_token');
    if (!refreshToken) throw new Error('Not connected to Dropbox');
    const body = new URLSearchParams({
      grant_type: 'refresh_token', refresh_token: refreshToken, client_id: appKey,
    });
    const res = await fetch(TOKEN_URL, { method: 'POST', body });
    if (!res.ok) throw new Error('Dropbox token refresh failed');
    const data = await res.json();
    await Meta.set('dropbox_access_token', data.access_token);
    await Meta.set('dropbox_expires_at', Date.now() + (data.expires_in * 1000));
    return data.access_token;
  }

  async function getValidAccessToken() {
    const expiresAt = await Meta.get('dropbox_expires_at', 0);
    let token = await Meta.get('dropbox_access_token');
    if (!token || Date.now() > expiresAt - 60000) {
      token = await refreshAccessToken();
    }
    return token;
  }

  async function downloadRemote() {
    const token = await getValidAccessToken();
    const res = await fetch('https://content.dropboxapi.com/2/files/download', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Dropbox-API-Arg': JSON.stringify({ path: REMOTE_PATH }),
      },
    });
    if (res.status === 409) return null; // file doesn't exist yet
    if (!res.ok) throw new Error('Dropbox download failed: ' + res.status);
    return res.json();
  }

  async function uploadRemote(obj) {
    const token = await getValidAccessToken();
    const res = await fetch('https://content.dropboxapi.com/2/files/upload', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
        'Dropbox-API-Arg': JSON.stringify({
          path: REMOTE_PATH, mode: 'overwrite', mute: true,
        }),
      },
      body: JSON.stringify(obj),
    });
    if (!res.ok) throw new Error('Dropbox upload failed: ' + res.status);
    return res.json();
  }

  return { connect, handleRedirectIfPresent, isConnected, disconnect, downloadRemote, uploadRemote };
})();
