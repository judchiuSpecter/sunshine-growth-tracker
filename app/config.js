/* ============================================================
   Sunshine — local configuration
   Fill in your own Dropbox App Key to enable automatic sync.
   Get one free at https://www.dropbox.com/developers/apps
     1. Create app -> "Scoped access" -> "App folder" access type
     2. Name it (e.g. "Sunshine Growth Tracker")
     3. Under Permissions tab, enable files.content.write + files.content.read
     4. Copy the "App key" below
     5. Under OAuth2 "Redirect URIs", add the exact URL this app is hosted at
        (e.g. https://yourname.github.io/sunshine/)
   Without a key, the app works fully offline — just no auto-sync between devices.
   ============================================================ */
window.SUNSHINE_CONFIG = {
  dropboxAppKey: '', // <-- paste your Dropbox app key here
};
