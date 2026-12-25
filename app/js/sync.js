/* ============================================================
   Sunshine — sync orchestration
   Fires on app open + right after any add/edit/status-change.
   Merge rule: last-write-wins per record, compared by updatedAt.
   ============================================================ */

const Sync = (() => {
  let syncing = false;
  let pendingAgain = false;

  function setPillState(state, label) {
    const pill = document.getElementById('syncPill');
    const labelEl = document.getElementById('syncLabel');
    if (!pill || !labelEl) return;
    pill.classList.remove('pending', 'off');
    if (state) pill.classList.add(state);
    labelEl.textContent = label;
  }

  async function mergeStore(storeName, remoteArr) {
    const localArr = await Store.all(storeName);
    const byId = new Map();
    localArr.forEach(r => byId.set(r.id, r));
    (remoteArr || []).forEach(remoteRec => {
      const localRec = byId.get(remoteRec.id);
      if (!localRec) {
        byId.set(remoteRec.id, remoteRec);
      } else {
        const lt = new Date(localRec.updatedAt || 0).getTime();
        const rt = new Date(remoteRec.updatedAt || 0).getTime();
        if (rt > lt) byId.set(remoteRec.id, remoteRec);
      }
    });
    const merged = Array.from(byId.values());
    await Store.putMany(storeName, merged);
    return merged;
  }

  async function run({ silent } = {}) {
    if (syncing) { pendingAgain = true; return; }
    const connected = await Dropbox.isConnected();
    if (!connected) {
      if (!silent) setPillState('off', 'Not connected · local only');
      return;
    }
    syncing = true;
    if (!silent) setPillState('pending', 'Syncing…');
    try {
      const remote = await Dropbox.downloadRemote();
      const remoteGrows = remote && remote.grows || [];
      const remoteHarvests = remote && remote.harvests || [];
      const mergedGrows = await mergeStore('grows', remoteGrows);
      const mergedHarvests = await mergeStore('harvests', remoteHarvests);
      await Dropbox.uploadRemote({
        version: 1,
        exportedAt: nowISO(),
        grows: mergedGrows,
        harvests: mergedHarvests,
      });
      await Meta.set('last_sync_at', nowISO());
      setPillState(null, 'Synced · just now');
      if (window.App && App.onDataChanged) App.onDataChanged();
    } catch (err) {
      console.error('Sync failed', err);
      setPillState('pending', 'Sync failed · will retry');
    } finally {
      syncing = false;
      if (pendingAgain) { pendingAgain = false; run({ silent: true }); }
    }
  }

  function queue() {
    // Fired right after a row add/edit/status-change — not periodic/background polling.
    run();
  }

  return { run, queue, setPillState };
})();
