# Set up Spotify

PCO Playlist Sync writes to Spotify through a small developer app that you create in your own Spotify account. This takes about ten minutes. You only do it once.

## Before you start

- **The Spotify account must have Premium.** Since early 2026, Spotify requires the owner of a developer app to have Premium. The app cannot check this for you, so it only shows a reminder. If the account is not Premium, Spotify refuses the sign-in or later requests.
- Use the account that should own the playlists. The app creates and edits playlists in that account, and it can only edit playlists that account owns.
- Spotify limits apps in development mode to a few authorized users. You only need the one account.

## 1. Create the Spotify app

1. Go to the [Spotify developer dashboard](https://developer.spotify.com/dashboard) and sign in.
2. Choose **Create app**.
3. Give it a name and a short description. Any name works, for example "Church Playlists".
4. In **Redirect URIs**, add the address below that fits how you reach the app. You can add both.
   - Plain HTTP (most home and church LAN installs): `http://127.0.0.1:8888/callback`
   - HTTPS (your own reverse proxy, or the built-in self-signed certificate): `https://<PUBLIC_URL host>/callback`, for example `https://playlists.example.org/callback`. It must match `PUBLIC_URL` in your `.env`, plus `/callback`.
5. The **Website** field is optional; leave it blank. If the form asks **Which API/SDKs are you planning to use?**, choose **Web API** (newer versions of the form don't ask).
6. Accept Spotify's terms and save.
7. Open your new app's **Settings** page on the Spotify dashboard and copy the **Client ID**. Choose **View client secret** and copy the **Client secret**.

The setup wizard's Spotify steps show the exact redirect address to use, with a copy button. If the wizard and this page ever disagree, follow the wizard.

## 2. Enter the app details

In the wizard, on the **Spotify app** step, paste the Client ID and the Client secret and choose **Save app details**.

![Setup step: Spotify app details](images/setup-spotify-app.png)

## 3. Sign in (paste-back)

Spotify only allows a plain `http` redirect to `127.0.0.1`. That address means "this computer", so on a server or another machine in your building the redirect lands on a page that cannot load. That is expected. The app works around it with a copy-and-paste step.

1. On the **Spotify sign-in** step, check that the redirect address shown is listed in your Spotify app's Redirect URIs.
2. Choose **Sign in to Spotify**, then **Open Spotify sign-in**. A new tab opens on Spotify.
3. Choose **Agree**.
4. Spotify sends that tab to `http://127.0.0.1:8888/callback?code=...&state=...`. The page shows an error such as "This site can't be reached". **That is normal.** Do not close the tab yet.
5. Copy the **whole address** from the tab's address bar.
6. Go back to the wizard tab, paste it into **Paste the address you landed on** and choose **Finish sign-in**.

![Setup step: paste the address Spotify sent you to](images/setup-spotify-paste-back.png)

The sign-in code in that address works only once and only for a short time, so paste it soon after. If it fails, choose **Start again** and repeat.

If you reach the app over HTTPS and the redirect address in your Spotify app is `https://.../callback`, the browser comes back to the app directly and you do not need to paste anything.

## If Spotify asks you to sign in again later

Spotify can end the connection (for example if you change your password or remove the app under your Spotify account's apps). The dashboard then shows a banner. Choose **Reconnect Spotify** and repeat the sign-in.

## Tips

- If a sign-in fails with "invalid redirect URI", the address in the Spotify app and the address shown in the wizard are not exactly the same. Check `http` or `https` and the path `/callback`. On plain HTTP the address is always `http://127.0.0.1:8888/callback`, even if you run the app on another port. With an `https://` `PUBLIC_URL`, it is `<PUBLIC_URL>/callback`.
- The app never adds tracks that Spotify marks as explicit.

Next: [install the app](install-mac.md) if you have not yet, then add your first playlist in the wizard.
