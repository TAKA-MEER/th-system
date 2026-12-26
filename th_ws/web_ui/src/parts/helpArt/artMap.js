// parts/helpArt/artMap.js — 説明の鍵（i18n/help.js）→ 絵の名前（index.jsx の SCENES）。
// 同じ意味のボタンは絵を共有する。鍵を足したらここにも足す（test/unit/help-art.test.js が縛る）。

export const HELP_ART = {
  stop: 'halt', run: 'drive', resume: 'resumeRun', replay: 'replayRun', toggle: 'toggle',
  finish: 'end', manual: 'stick', save: 'save', 'teach-save': 'routeSave', brake: 'brake', tracker: 'person', look: 'look',
  'jog-speed': 'speed',

  'map-rotate-left': 'rotl', 'map-rotate-right': 'rotr', 'map-reset-view': 'all', 'map-follow': 'follow',
  'map-costmap': 'inh', 'map-camcolor': 'camColor', 'map-legend': 'legend',
  'map-3d': 'cube3d', 'map-3d-height': 'slider',

  venueOpen: 'openMap', pinGo: 'goPin', nextPanel: 'nextPanel', destHome: 'ret', summon: 'summon', record: 'record',
  abort: 'abort', reroute: 'reroute', measure: 'measure', 'measure-open': 'measureOpen', unstop: 'unstop', camera: 'camera',

  's14-proceed': 'proceed', 's14-delete': 'routeDelete', 's14-undo': 'routeRestore', 's14-dir': 'direction', 's14-global': 'locate',
  's14-speed': 'speed3', 's14-reselect': 'reselect',

  's20-start-map': 'startMap', 's20-resume': 'resume', 's20-reset': 'resetAll', 's20-method': 'method',
  's20-reg-home': 'home', 's20-reg-panel': 'panel', 's20-reg-cancel': 'regCancel', 's20-maptap-confirm': 'tapPlace',
  's20-pinwarn-retreat': 'retreat', 's20-pinwarn-place': 'nearPlace',
  's20-order-start': 'order', 's20-order-commit': 'orderDone', 's20-order-redo': 'redo', 's20-order-cancel': 'orderCancel',
  's20-return-home': 'ret', 's20-pin-rename': 'rename', 's20-pin-reregister': 'reregister', 's20-pin-delete': 'pinDelete',
  's20-pin-prev': 'orderPrev', 's20-pin-next': 'orderNext', 's20-pin-close': 'closeCard',

  's10-distance': 'distance', 's10-radar': 'radar', 's10-range': 'range', 's12-map': 'swap', 's12-new-start': 'teachFollow', 's12-reselect': 'overwrite',
  's11-gauge': 'gauge', 's11-surround': 'surround', 's13-new-start': 'teachManual', 's13-reselect': 'overwrite',

  's30-back': 'checkEnd', 's30-confirm': 'check', 's30-abort': 'checkStop', 's30-goto': 'toFix', 's30-motor': 'motor',
  's31-abort': 'toCheck', 's31-back': 'toCheck', 's31-chk': 'tickList',
  's40-abort': 'calibStop', 's40-next': 'calibSteps', 's40-history': 'history', 's40-history-close': 'historyClose', 's40-opcheck': 'toCheck',

  's01-field': 'openField', 's01-drive': 'openDrive', 's01-maint': 'openMaint', 's01-auto': 'auto', 's01-settings': 'settings',
  's01-back': 'menuBack', 's01-shutdown': 'shutdown', 's01-connect': 'connect',
  's01-mode-follow': 'followRun', 's01-mode-manual': 'stick', 's01-mode-teach-follow': 'teachFollow', 's01-mode-teach-manual': 'teachManual',
  's01-mode-replay': 'replayRun', 's01-mode-prep': 'prepare', 's01-mode-at-home': 'testDay', 's01-mode-opcheck': 'check', 's01-mode-calib': 'calib',

  's00-advance': 'toMenu', 's00-dev': 'switchList',

  's50-back': 'settingsBack', 's50-save': 'settingSave', 's50-run': 'speedLevels', 's50-loc': 'fitMap', 's50-notify': 'sounds',
  's50-screen': 'screenLook', 's50-link': 'linkCamera', 's50-log': 'faultLog', 's50-blind': 'blind', 's50-dev': 'switchList',
  's50-dev-toggle': 'switchOn', 's50-help': 'helpTip', 's50-orientation': 'screenLook', 's50-font': 'fontSize',
  's50-speaker-test': 'chimeTest', 's50-speaker-manual-chime': 'chimeManual', 's50-goto-calib': 'toBlind',

  's60-finish': 'end',
}

// 試験準備の手順の案内（番号 → 絵の名前）
export const GUIDE_ART = { 1: 'home', 2: 'panel', 3: 'order', 4: 'save' }
