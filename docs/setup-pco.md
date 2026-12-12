# Set up Planning Center

PCO Playlist Sync reads your plans from Planning Center with a **Personal Access Token**. You create the token once and paste it into the setup wizard.

> **The app only reads.** It never creates, edits or deletes anything in Planning Center. It uses read requests only, and the code and tests are built to make a write impossible. You can create the token from a regular account without worrying that the app will change your plans.

![Setup step: Planning Center](images/setup-pco.png)

## Create the token

1. Sign in to Planning Center with the account you want the app to read as. That account must be able to see the service types you want to use.
2. Open Planning Center's developer page: <https://api.planningcenteronline.com/oauth/applications>.
3. Scroll to **Personal Access Tokens** and create a new token. Give it a name you will recognise, such as "Playlist Sync". Leave the **Versions** settings at their defaults. The app is built for the Services version **2018-11-01**, which is the default.
4. Copy the **Application ID** and the **Secret**. Planning Center shows the secret only once, so keep the page open until you have pasted it into the app.

## Connect it in the app

1. In the setup wizard, on the **Planning Center** step, paste the Application ID and the Secret.
2. Choose **Test and save**. The app checks the token by reading your organization's name.
3. If the test fails, check that you copied both values without spaces, then try again.

If Planning Center ever rejects the token, the dashboard shows a banner with **Reconnect Planning Center**. It takes you back to this step to enter a new token. To stop the app from reading Planning Center, delete the token in Planning Center.

## What the app reads

Service types, plans and plan times, the songs in each plan (title, author, CCLI number, arrangement, key) and links attached to songs. It does not read people, giving or any other part of Planning Center.

The token is stored encrypted on your machine. See [SECURITY.md](../SECURITY.md).

Next: [set up Spotify](setup-spotify.md).
