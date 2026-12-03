# X Mass Unfollow

A small Chrome extension for unfollowing profiles from the X Following page. It works through the visible X interface and does not ask for your password or use X API keys.

## Install

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode**.
3. Choose **Load unpacked** and select this folder.

## Use

1. Open `https://x.com/YOUR_HANDLE/following` and let the list load. Refresh the tab if it was already open when you installed the extension.
2. Click the extension button while the X Following tab is active. It opens a separate review tab linked to that X tab.
3. Set how many profiles to scan (1–500) and the pause between unfollow actions.
4. Optionally filter by name or handle, keep verified accounts, or keep accounts marked **Follows you**.
5. Choose **Scan Following page**. The extension checks up to your scan limit on the linked X tab and collects matching profiles without unfollowing anyone.
6. Review each profile’s picture, name, handle, and bio. Uncheck profiles you want to keep, or use **All** and **None**.
7. Choose **Unfollow selected profiles** and confirm the prompt. Keep both tabs open while it runs. Use **View X tab** to return to the source tab.

Changing the scan limit or filters requires a new scan. The unfollow run uses only selected profiles found in that scan and stops after all selected profiles are unfollowed or it can no longer find them. It also stops if the page changes or a confirmation cannot be verified. The **Follows you** filter depends on X showing that English label. X can change its page markup, so if the extension stops unexpectedly, check the page before restarting.
