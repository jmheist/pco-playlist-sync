# Set up Planning Center

PCO Playlist Sync reads your plans from Planning Center with a **Personal Access Token**. You create the token once and paste it into the setup wizard.

> **The app only reads.** It never creates, edits or deletes anything in Planning Center. It uses read requests only, and the code and tests are built to make a write impossible. You can create the token from a regular account without worrying that the app will change your plans.

![Setup step: Planning Center](images/setup-pco.png)

## Create the token

1. Sign in to Planning Center with the account you want the app to read as. That account must be able to see the service types you want to use.
2. Open Planning Center's developer page: <https://api.planningcenteronline.com/oauth/applications>. This is where Planning Center lets you create the token. It is safe to use.
3. Scroll to **Personal Access Tokens** and create a new token. Give it a name you will recognise, such as "Playlist Sync". If the form has **Versions** settings, leave them as they are. They don't matter.
4. Copy the **Client ID** and the **Secret**. (Older Planning Center pages called the Client ID the *Application ID*; it is the same value.) Planning Center shows the secret only once, so keep this page open until you have pasted it into the app.

## Connect it in the app

1. Go back to the app in your browser. In the setup wizard, on the **Planning Center** step, paste the Client ID and the Secret.
2. Choose **Test and save**. The app checks the token by reading your organization's name. When it works, the wizard moves on to the next step.
3. If the test fails, check that you copied both values without spaces, then try again.

## Replacing the token

You can enter a new token at any time on the **Planning Center** step of Setup, for example if the old one was deleted or you want it under a different account. If Planning Center rejects the saved token, the Playlists page shows a banner with **Reconnect Planning Center** that takes you there.

Replacing the token is safe:

- **Nothing has to be set up again.** Playlists are linked to service types and plans by their Planning Center IDs, which stay the same for any token from the same organization. Your playlists, plan choices, pins and song matches all carry on.
- **The new token is checked first.** The app only saves it after Planning Center accepts it. If it fails, the old one stays in place.
- **A token from a different Planning Center organization is refused** while any playlist is set up, because that organization has different IDs and the playlists would lose their plans. Create the token while signed in to the same organization. (With no playlists set up yet, switching organizations is allowed.)

To stop the app from reading Planning Center, delete the token in Planning Center.

## If Planning Center retires the API version

Planning Center keeps old API versions working for years, but it can retire one. If it retires the version this release uses, syncing pauses and the Playlists page says so. **The fix is to update the app**, not to make a new token: newer releases move to a newer version. Your playlists are left exactly as they were while syncing is paused, and syncing carries on by itself after the update. See [Upgrade](upgrade-rollback.md#upgrade).

## What the app reads

Service types, plans and plan times, the songs in each plan (title, author, CCLI number, arrangement, key) and links attached to songs. It does not read people, giving or any other part of Planning Center.

The token is stored encrypted on your machine. See [SECURITY.md](../SECURITY.md).

To change these keys later, open **Settings → Connections**.

Next: [set up Spotify](setup-spotify.md).
