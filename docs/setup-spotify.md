# Set up Spotify

PCO Playlist Sync writes to Spotify through a small developer app that you create in your own Spotify account. This takes about ten minutes. You only do it once.

## Before you start

- **The Spotify account must have Premium.** Since early 2026, Spotify requires the owner of a developer app to have Premium. The app cannot check this for you, so it only shows a reminder. If the account is not Premium, Spotify refuses the sign-in or later requests.
- Use the account that should own the playlists. The app creates and edits playlists in that account, and it can only edit playlists that account owns.
- Spotify limits apps in development mode to a few authorized users. You only need the one account.

## 1. Create the Spotify app

1. Go to the [Spotify developer dashboard](https://developer.spotify.com/dashboard), signed in with the account that will own the playlists, and choose **Create app**.
2. **App name** and **App description**: anything you like, for example "Church Playlists" and "Builds playlists from Planning Center". Both are required.
3. **Website**: optional. Leave it blank.
4. **Redirect URI**: this is the address Spotify sends you back to after you sign in. Paste the address that fits how you reach the app, exactly, with no slash at the end, and choose **Add**. It then appears in the list above the field. You can add both.
   - Plain HTTP (most home and church LAN installs): `http://127.0.0.1:8888/callback`
     (If you followed the [Mac guide](install-mac.md), this is the one.)
   - HTTPS (your own reverse proxy, or the built-in self-signed certificate): `https://<PUBLIC_URL host>/callback`, for example `https://playlists.example.org/callback`. It must match `PUBLIC_URL` in your `.env`, plus `/callback`.
5. If the form asks **Which API/SDKs are you planning to use?**, choose **Web API**. Newer versions of the form don't ask; that's fine.
6. Tick **I understand and agree with Spotify's Developer Terms of Service and Design Guidelines** and choose **Save**.
7. On the app's page, open **Settings**. Copy the **Client ID**, then choose **View client secret** and copy the **Client secret**.

The setup wizard's Spotify steps show the exact redirect address to use, with a copy button. If the wizard and this page ever disagree, follow the wizard.

## 2. Enter the app details

In the wizard, on the **Spotify app** step, paste the Client ID and the Client secret and choose **Save app details**.

![Setup step: Spotify app details](images/setup-spotify-app.png)

## 3. Sign in (paste-back)

This step looks odd but takes one minute. After you agree, Spotify sends your browser to a page that cannot load. That is expected. You copy that page's address and paste it into the app. (The reason: Spotify only allows a plain `http` redirect to `127.0.0.1`, which means "this computer".)

1. On the **Spotify sign-in** step, check that the redirect address shown is listed in your Spotify app's Redirect URIs.
2. Choose **Sign in to Spotify**, then **Open Spotify sign-in**. A new tab opens on Spotify.
3. Spotify shows **Allow Spotify to connect to** with your app's name and the account it will use. Check that it is the account that should own the playlists; if not, choose **Not you?** and switch. Spotify lists what the app may do (view your account data and playlists, and create and edit playlists). Choose **Agree**.
4. Spotify sends that tab to `http://127.0.0.1:8888/callback?code=...&state=...`. The page shows an error such as "This site can't be reached". **That is normal.** Do not close the tab yet.
5. Copy the **whole address** from the tab's address bar.
6. Go back to the wizard tab, paste it into **Paste the address you landed on** and choose **Finish sign-in**.

![Setup step: paste the address Spotify sent you to](images/setup-spotify-paste-back.png)

The sign-in code in that address works only once and only for a short time, so paste it soon after. If it fails, choose **Start again** and repeat.

If you reach the app over HTTPS and the redirect address in your Spotify app is `https://.../callback`, the browser comes back to the app directly and you do not need to paste anything.

## If Spotify asks you to sign in again later

Spotify can end the connection (for example if you change your password or remove the app under your Spotify account's apps). The Playlists page then shows a banner. Choose **Reconnect Spotify** and repeat the sign-in.

To change the app keys or sign in again later, open **Settings → Connections**.

The app refuses to sign in with a different Spotify account while it has playlists, so they can't end up split across two accounts. To move to another account, delete the playlists in the app first, then sign in with the new account.

## Tips

- If a sign-in fails with "invalid redirect URI", the address in the Spotify app and the address shown in the wizard are not exactly the same. Check `http` or `https` and the path `/callback`. On plain HTTP the address is always `http://127.0.0.1:8888/callback`, even if you run the app on another port. With an `https://` `PUBLIC_URL`, it is `<PUBLIC_URL>/callback`.
- The app never adds tracks that Spotify marks as explicit.

Next: [install the app](install-mac.md) if you have not yet, then add your first playlist in the wizard.
