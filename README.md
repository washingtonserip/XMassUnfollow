# X Mass Unfollow

A small Chrome extension for unfollowing profiles from the X Following page. It works through the visible X interface and does not ask for your password or use X API keys.

## Install

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode**.
3. Choose **Load unpacked** and select this folder.

## Use

1. Open `https://x.com/YOUR_HANDLE/following` and let the list load. Refresh the tab if it was already open when you installed the extension.
2. Click the extension button while the X Following tab is active. A compact popup opens with scan controls and filters.
3. Set how many new profiles to scan (1–500) in the popup or the full page’s **Config** tab, and any filters you need: name and handle, bio, follower and following counts, or accounts to keep. The popup and full review page share the same settings; changes in either place appear in the other.
4. Choose **Scan Following page** in the popup. The extension skips profiles already in the cache for that Following account, scrolls past them, and checks up to your limit of new profiles. It collects matches without unfollowing anyone.
5. Review the matches in the popup. Uncheck profiles you want to keep, or use **All** and **None**. Choose **Unfollow selected** and confirm in the popup. The **Config** tab controls the minimum and maximum interval in seconds, break duration in minutes, and number of confirmed unfollows between breaks. Defaults are 1–30 seconds and a 15-minute break after every 30 unfollows, before the next profile. Valid changes save automatically and apply to the next run; Config remains editable during active or paused runs; the current run keeps its original settings. Use **Pause unfollow** and **Resume unfollow** to continue the same run without resetting its count or wait time. **End run** finishes it permanently. Keep the X Following tab open; closing the popup does not stop the run.
6. Choose **Open full review** if you want the larger profile list, cache, or debug log. Starting an unfollow from the full review page activates the linked X tab first. Use **View X tab** to return to it at any time.

The **Cache** tab shows each scanned profile’s picture, name, handle, bio, and displayed follower and following counts. Search by name, handle, or bio; remove individual profiles to include them in a future scan; or clear the account’s cache to start over. For profiles cached by an older version of the extension, choose **Load missing details** to fetch their information. You can stop that process and resume it later.

The **History** tab lists confirmed unfollows with the profile, bio, source Following account, and time. The newest 5,000 records are saved locally. Older history entries recover their bios from the local scan cache when available. Reload both the extension and the X Following tab after updating: the popup blocks unfollowing when the page still has an older script that cannot record history. Actions made before recording was active cannot be reconstructed from the scan cache.

The **Debug** tab keeps a local list of errors and warnings from scans, cache loading, unfollowing, and the review tab. Entries include a timestamp and context; repeated issues are grouped. The newest 200 entries remain after closing or restarting the extension until you choose **Clear log**. The tab is available even when the linked X tab is closed.

Changing the scan limit or filters requires a new scan. Cached profiles are skipped and do not count toward the limit or appear in the review list. Remove a profile from the cache if you want to scan it again. The unfollow run uses only selected profiles found in that scan and stops after all selected profiles are unfollowed or it can no longer find them. It also stops if the page changes or a confirmation cannot be verified. The **Follows you** filter depends on X showing that English label. X can change its page markup, so if the extension stops unexpectedly, check the page before restarting.

Scans read profile bios from the Following page or X's profile hover cards and read each new profile page for its counts, so larger scans take longer. X may round large counts. An unreadable bio is shown as **Bio not loaded**, and the **No bio** filter only includes profiles confirmed to have no bio. A profile whose required count cannot be read is left out of the results and recorded in the cache; remove it from the **Cache** tab to retry it.

The bio reader uses the visible text in Following rows when X no longer exposes its older description selectors. Empty bios saved by an earlier reader can be loaded with **Load missing details** in the Cache tab. After updating the extension, refresh the X Following tab before scanning so its content script is updated too.
