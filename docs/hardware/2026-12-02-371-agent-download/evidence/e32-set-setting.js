(async()=>{let req;window.webpackChunksteamui.push([[Symbol()],{},r=>{req=r}]);const C=req("29303").Ne;const m=new C();m.set_download_while_app_running(__V__);
SteamClient.Settings.SetSetting(m.serializeBase64String());await new Promise(r=>setTimeout(r,1500));return String(settingsStore.clientSettings.download_while_app_running)})()
