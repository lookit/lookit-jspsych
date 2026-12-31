---
"@lookit/record": patch
---

Fix the `TrialRecordExtension` so that a blank `wait_for_upload_message` (`""`)
shows no message, as documented. Previously the default "uploading video, please
wait..." message was displayed.
