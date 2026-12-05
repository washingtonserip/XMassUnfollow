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
4. Open the filter groups you need: name and handle, bio, follower and following counts, or accounts to keep. Group headers show how many filters are active.
5. Choose **Scan Following page**. The extension checks up to your scan limit of profiles on the linked X tab and collects matches without unfollowing anyone. Repeat scans reuse saved details for profiles already checked for that Following account.
6. Review each profile’s picture, name, handle, and bio. Uncheck profiles you want to keep, or use **All** and **None**.
7. Choose **Unfollow selected profiles** and confirm the prompt. Keep both tabs open while it runs. Use **View X tab** to return to the source tab.

The **Cache** tab shows each scanned profile’s picture, name, handle, bio, and displayed follower and following counts. Search by name, handle, or bio; remove individual profiles to fetch their details again on a future scan; or clear the account’s cache to start over. For profiles cached by an older version of the extension, choose **Load missing details** to fetch their information. Scan the Following page again to check bios that could not be loaded from profile pages. You can stop that process and resume it later.

The **Debug** tab keeps a local list of errors and warnings from scans, cache loading, unfollowing, and the review tab. Entries include a timestamp and context; repeated issues are grouped. The newest 200 entries remain after closing or restarting the extension until you choose **Clear log**. The tab is available even when the linked X tab is closed.

Changing the scan limit or filters requires a new scan. Cached profiles are checked against the current filters using saved details and the current Following page card. Clear the cache only if you want to fetch all profile details again. The unfollow run uses only selected profiles found in that scan and stops after all selected profiles are unfollowed or it can no longer find them. It also stops if the page changes or a confirmation cannot be verified. The **Follows you** filter depends on X showing that English label. X can change its page markup, so if the extension stops unexpectedly, check the page before restarting.

Scans read profile bios from the Following page or X's profile hover cards and read each new profile page for its counts, so larger scans take longer. X may round large counts. An unreadable bio is shown as **Bio not loaded**, and the **No bio** filter only includes profiles confirmed to have no bio. A profile whose required count cannot be read is left out of the results and recorded in the cache; remove it from the **Cache** tab to retry it.
