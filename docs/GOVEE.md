# Govee H60A1 setup

Album Glow uses the official Govee API for one H60A1 on Wi-Fi. The LED Lights
strip still connects directly to the browser over Bluetooth.

## Preview configuration

1. Complete the fixture's Wi-Fi setup in Govee Home and confirm that color
   and brightness changes work from that app.
2. In Govee Home, apply for an API key under **My Profile → About Us**.
3. In the existing Vercel **album-glow** project's Preview environment,
   configure the following secrets. Scope them to the preview branch if
   your Vercel settings allow it.

   | Variable | Value |
   | --- | --- |
   | `GOVEE_API_KEY` | The Govee API key. |
   | `GOVEE_DEVICE_ID` | The exact `device` value for your `H60A1` from [Govee's device list](https://developer.govee.com/reference/get-you-devices). |
   | `ALBUM_GLOW_PAIRING_CODE` | A randomly generated secret of at least 24 characters. A password manager can generate and store it. |

4. Redeploy the preview after setting the variables. Open it and enter the
   **pairing code** under **Settings → Ceiling Light → Connect Ceiling Light**.
   The API key stays in Vercel. Album Glow remembers the pairing code for the
   browser tab session.

## Fixture check before release

- Choose **Ceiling Light** in the **Light** dropdown beneath the Spotify sync button.
  Try a manual color, then change its
  brightness. Check the main light and backlight on the actual fixture.
- Choose **Unsync Ceiling Light**. Check that the fixture stays on and looks
  like its regular white mode. If needed, adjust its color temperature in
  Settings. Test **Sync Ceiling Light** to restore color control.
- Select **Both** and try a manual color, then select **LED Lights**
  and verify that only the LED Lights follow the shared color controls. The
  individual brightness and white controls target the device in their label.
- To try Spotify in the preview, use a stable HTTPS preview URL registered as
  a Spotify redirect. The existing production callback continues to serve
  the production site. If you test only manual colors in the preview, no
  preview Spotify setup is needed.

The Govee endpoint accepts only power-on, non-black RGB, native white within
the reported Kelvin range, and positive brightness for the configured fixture.
The existing LED Lights power button still controls the strip. Preview and
production settings are separate. Add the secrets to production only after
the fixture check and release approval.
