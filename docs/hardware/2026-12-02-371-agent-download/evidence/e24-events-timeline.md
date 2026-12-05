e24-events.raw: 9 lines; line 1-8 are part 1's failed read (the tunnel was down); line 9 holds the first 65536 of the ~90 KB the listener kept, so the last kept frames are missing here. Complete frames recovered: 121 of the 183 the listener reported when it was removed.
121 install.download events, 17:34:58.372 to 17:39:29.685 CET; error values: ['null']; phases in order of first appearance: ['starting', 'preparing', 'downloading']
| # | CET | phase | percent | bytes done / total | B/s | secondsLeft | playable |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 17:34:58.372 | starting | 0 | None / None | 0 | None | False |
| 2 | 17:34:58.624 | preparing | 0 | None / None | 0 | None | False |
| 12 | 17:35:21.655 | downloading | 0.42 | 18461688 / 4401709011 | 790164 | 5407 | False |
| 26 | 17:35:53.436 | downloading | 11 | 484356928 / 4401709011 | 11046926 | 355 | False |
| 28 | 17:35:57.941 | downloading | 11.31 | 497628731 / 4401709011 | 7367751 | 530 | True |
| 42 | 17:36:29.725 | downloading | 19.63 | 863840034 / 4401709011 | 10442083 | 340 | True |
| 56 | 17:37:01.504 | downloading | 27.69 | 1218933892 / 4401709011 | 11760852 | 272 | True |
| 70 | 17:37:33.541 | downloading | 36.17 | 1592094302 / 4401709011 | 11852734 | 239 | True |
| 84 | 17:38:05.344 | downloading | 44.48 | 1957828266 / 4401709011 | 11904873 | 206 | True |
| 98 | 17:38:37.380 | downloading | 52.88 | 2327638760 / 4401709011 | 11550536 | 181 | True |
| 112 | 17:39:09.164 | downloading | 61.08 | 2688633484 / 4401709011 | 11652898 | 148 | True |
| 120 | 17:39:27.434 | downloading | 65.64 | 2889139627 / 4401709011 | 11694025 | 130 | True |
| 121 | 17:39:29.685 | downloading | 66.28 | 2917323616 / 4401709011 | 11717102 | 127 | True |

first of each phase and playable value: {'starting/playable=False': '17:34:58.372', 'preparing/playable=False': '17:34:58.624', 'downloading/playable=False': '17:35:21.655', 'downloading/playable=True': '17:35:57.941'}
events per phase: {'starting': 1, 'preparing': 10, 'downloading': 110}
events with a byte total: 110 ; max rate 12262115 ; percent never falls while downloading: True ; gaps over 5 s between events: []
last recovered event: {"cet": "17:39:29.685", "phase": "downloading", "percent": 66.28, "done": 2917323616, "total": 4401709011, "playable": true, "error": null}
preparing events (percent 0, no bytes): 10 from 17:34:58.624 to 17:35:19.402
