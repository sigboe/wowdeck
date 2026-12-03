#!/usr/bin/env bash
# E-26's action at 90 %: delete _classic_era_/WoWClassic.exe in the download's WoW folder
echo "$(date '+%F %T.%N') action start: WOW_FOLDER=$WOW_FOLDER"
bash /tmp/wowdeck-e2x/remote.sh del_exe
