185 HTTP requests in the log: 1 POST /install/<uid> (finalize), 181 GET /install/<uid> (progress), 2 others
others by method and path: ['GET /agent -> 200']

finalize: 2026-12-02 16:34:58.0596 UTC (17:34:58.059000 CET*) -> 200 in 19.168 ms
  request: {"account_country":"USA","finalized":true,"game_dir":"Z:/home/sigurdb/Games/World of Warcraft Classic Era","geo_ip_country":"US","language":["enus"],"selected_asset_locale":"enus","selected_locale":"enus","shortcut":"none","tome_torrent":""}
  response: {"response_uri":"/install/wow_classic_era","result_uri":"/game/wow_classic_era"}

progress answers: 181; status codes [200]; first 2026-12-02 16:35:00.0890 UTC (17:35:00 CET), last 2026-12-02 16:41:51.0490 UTC (17:41:51 CET)
| # | Agent time (CET) | +s | state | progress | stage | current / total | rate B/s | ETA s | playable | installed | complete | download_current |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 17:35:00 | 0 | 1003 | 0.0000 | 3 | 19782608 / 189569105 | 0 | 16979 | False | False | False | None |
| 2 | 17:35:03 | 3 | 1003 | 0.0000 | 3 | 47366028 / 189569105 | 0 | 14928 | False | False | False | None |
| 3 | 17:35:05 | 5 | 1003 | 0.0000 | 3 | 75601332 / 189569105 | 0 | 12856 | False | False | False | None |
| 4 | 17:35:07 | 7 | 1003 | 0.0000 | 3 | 96067748 / 189569105 | 0 | 9351 | False | False | False | None |
| 5 | 17:35:10 | 10 | 1003 | 0.0000 | 3 | 124701964 / 189569105 | 0 | 7235 | False | False | False | None |
| 6 | 17:35:12 | 12 | 1003 | 0.0000 | 3 | 131088720 / 189569105 | 0 | 6347 | False | False | False | None |
| 7 | 17:35:14 | 14 | 1003 | 0.0000 | 3 | 154104636 / 189569105 | 0 | 3547 | False | False | False | None |
| 8 | 17:35:16 | 16 | 1003 | 0.0000 | 3 | 166015182 / 189569105 | 0 | 2356 | False | False | False | None |
| 9 | 17:35:19 | 19 | 1003 | 0.0000 | 3 | 187668605 / 189569105 | 0 | 866 | False | False | False | None |
| 10 | 17:35:21 | 21 | 1003 | 0.0042 | 500 | 18461688 / 4401709011 | 790164 | 5407 | False | False | False | [7901648, 0, 0] |
| 24 | 17:35:53 | 53 | 1003 | 0.1100 | 500 | 484356928 / 4401709011 | 11046926 | 355 | False | False | False | [362338509, 0, 0] |
| 26 | 17:35:57 | 57 | 1003 | 0.1131 | 500 | 497628731 / 4401709011 | 7367751 | 530 | True | True | False | [362338509, 13271803, 0] |
| 40 | 17:36:29 | 89 | 1003 | 0.1963 | 500 | 863840034 / 4401709011 | 10442083 | 340 | True | True | False | [362338509, 379483106, 0] |
| 54 | 17:37:01 | 121 | 1003 | 0.2769 | 500 | 1218933892 / 4401709011 | 11760852 | 272 | True | True | False | [362338509, 734576964, 0] |
| 68 | 17:37:33 | 153 | 1003 | 0.3617 | 500 | 1592094302 / 4401709011 | 11852734 | 239 | True | True | False | [362338509, 1107737374, 0] |
| 82 | 17:38:05 | 185 | 1003 | 0.4448 | 500 | 1957828266 / 4401709011 | 11904873 | 206 | True | True | False | [362338509, 1473471338, 0] |
| 96 | 17:38:37 | 217 | 1003 | 0.5288 | 500 | 2327638760 / 4401709011 | 11550536 | 181 | True | True | False | [362338509, 1843281832, 0] |
| 110 | 17:39:08 | 248 | 1003 | 0.6108 | 500 | 2688633484 / 4401709011 | 11652898 | 148 | True | True | False | [362338509, 2204276556, 0] |
| 124 | 17:39:41 | 281 | 1003 | 0.6888 | 500 | 3031829424 / 4401709011 | 10743920 | 128 | True | True | False | [362338509, 2547472496, 0] |
| 138 | 17:40:12 | 312 | 1003 | 0.7557 | 500 | 3326410023 / 4401709011 | 11165747 | 98 | True | True | False | [362338509, 2694671571, 147381524] |
| 152 | 17:40:45 | 345 | 1003 | 0.8406 | 500 | 3700067277 / 4401709011 | 11908663 | 59 | True | True | False | [362338509, 2694671571, 521038778] |
| 166 | 17:41:17 | 377 | 1003 | 0.9149 | 500 | 4027276117 / 4401709011 | 11381923 | 34 | True | True | False | [362338509, 2694671571, 848247618] |
| 179 | 17:41:46 | 406 | 1003 | 0.9904 | 500 | 4359452507 / 4401709011 | 11506567 | 4 | True | True | False | [362338509, 2694671571, 1180424008] |
| 180 | 17:41:49 | 409 | 1003 | 0.9970 | 500 | 4388609953 / 4401709011 | 11474200 | 2 | True | True | False | [362338509, 2694671571, 1209581454] |
| 181 | 17:41:51 | 411 | 1004 | 1.0000 | 1000 | 0 / 0 | 0 | 0 | True | True | True | [362338509, 2694671571, 1222680512] |

first stage 500 (downloading): 17:35:21 CET, 21.0 s after the first answer
first total > 0 in stage 500: 17:35:21 CET, 21.0 s after the first answer
first download_rate > 0: 17:35:21 CET, 21.0 s after the first answer
first playable true: 17:35:57 CET, 57.0 s after the first answer
first installed true: 17:35:57 CET, 57.0 s after the first answer
first download_complete true: 17:41:51 CET, 411.0 s after the first answer
first state 1004: 17:41:51 CET, 411.0 s after the first answer
last state 1003: 17:41:49 CET, 408.9 s after the first answer
distinct stage states: [3, 500, 1000]
distinct totals in stage 500: [4401709011]
distinct states: [1003, 1004]
max download_rate: 12262115
keys of the last answer: ['active_config_key', 'background_download_available', 'background_download_complete', 'branch', 'build_config_kv_pairs', 'current_version', 'download_complete', 'download_current', 'download_rate', 'download_remaining', 'download_total', 'estimated_time_in_sec', 'extended_status', 'ignore_disc', 'installed', 'local_version', 'needs_rebase', 'patch_application_complete', 'paused', 'playable', 'playable_progress', 'product_family', 'progress', 'region', 'regional_version_info', 'shared_container_info', 'state', 'thresholds', 'update_applied', 'update_bytes_current', 'update_bytes_total', 'using_media', 'write_rate']
keys of the first answer: ['active_config_key', 'background_download_available', 'background_download_complete', 'branch', 'current_version', 'download_complete', 'download_rate', 'download_remaining', 'estimated_time_in_sec', 'extended_status', 'ignore_disc', 'installed', 'local_version', 'needs_rebase', 'patch_application_complete', 'paused', 'playable', 'playable_progress', 'product_family', 'progress', 'region', 'regional_version_info', 'shared_container_info', 'state', 'using_media', 'write_rate']
