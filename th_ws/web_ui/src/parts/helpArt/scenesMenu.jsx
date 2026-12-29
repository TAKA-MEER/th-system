// parts/helpArt/scenesMenu.jsx — メニュー・接続確認・点検・校正・設定の絵。
import {
  A, At, Arrow, Bad, Board, Card, Gear, Goal, Good, Home, Knob, Person, Pin, Robot, Room, Row, Ruler, Screen, Start, Stick, T, Tiles,
  Waves, Way, Wrench, INK, MAP_COST, MAP_FREE, MAP_OCCUPIED, OK, PAPER, SEL, SOFT,
} from './kit.jsx'

const Tick = ({ x = 0, y = 0, k = 1, color = OK }) => <path transform={`translate(${x} ${y}) scale(${k})`} d="M-11 0l8 9l14 -17" stroke={color} strokeWidth="5.5" fill="none" />
const Dash = ({ x, y }) => <path d={`M${x - 9} ${y}H${x + 9}`} stroke={SEL} strokeWidth="5" />
const Speaker = ({ x, y }) => <path transform={`translate(${x} ${y})`} d="M-20 -9H-8L8 -23V23L-8 9H-20Z" fill={INK} />
// 点検の一覧（4 行）。on＝選んでいる行、mark(i, x, y)＝行の右端の印
const CheckRows = ({ x = 30, on, mark }) => [0, 1, 2, 3].map((i) => (
  <g key={i}><Row x={x} y={16 + i * 44} w={170} on={i === on} />{i === on && <circle cx={x + 148} cy={34 + i * 44} r="15" fill={PAPER} />}{mark(i, x + 148, 34 + i * 44)}</g>
))
// タイルを押すと、中のタイルが出る。items＝[絵, 名前]
function OpenTiles({ from, items }) {
  const four = items.length > 2
  return (
    <>
      <Card x={18} y={52} w={96} h={96} rx={10} /><At x={66} y={100}>{from}</At><Arrow x={121} y={100} w={32} />
      {items.map(([art, name], i) => {
        const x = four ? 162 + (i % 2) * 116 : 162
        const y = 16 + (four ? i >> 1 : i) * 88
        return (
          <A key={name} c={(four ? i >> 1 : i) ? 's2' : 's1'}>
            <Card x={x} y={y} w={four ? 108 : 224} h={80} rx={8} />
            {four
              ? <><At x={x + 54} y={y + 28} k={0.62}>{art}</At><T x={x + 54} y={y + 70} s={19}>{name}</T></>
              : <><At x={x + 36} y={y + 40} k={0.85}>{art}</At><T x={x + 74} y={y + 48} s={22} a="start">{name}</T></>}
          </A>
        )
      })}
    </>
  )
}
const Slider = ({ y, from, to }) => (
  <><path d={`M205 ${y}H355`} stroke={SOFT} strokeWidth="9" strokeLinecap="round" /><A c="go" x={from - to}><circle cx={to} cy={y} r="14" fill={SEL} stroke={INK} strokeWidth="3" /></A></>
)
const Device = ({ x, name }) => <><Card x={x} y={72} w={76} h={60} /><T x={x + 38} y={110} s={20}>{name}</T></>
// 「切│入」（D166）。沈んだ濃い側が選んでいる方。n 番目の間合いで「切」から「入」へ替わる
const Side = ({ x, sel, children }) => (
  <g>
    {!sel && <rect x={x} y="-10" width="38" height="28" rx="4" fill={INK} />}
    <rect x={x} y={sel ? -10 : -16} width="38" height="28" rx="4" fill={sel ? SEL : PAPER} stroke={INK} strokeWidth="3" />
    <T x={x + 19} y={sel ? 11 : 5} s={20} fill={sel ? PAPER : INK}>{children}</T>
  </g>
)
const Sides = ({ on }) => (
  <><rect x="-46" y="-22" width="92" height="46" rx="7" fill={SOFT} /><Side x={-41} sel={!on}>切</Side><Side x={3} sel={on}>入</Side></>
)
const Switch = ({ x, y, n }) => (
  <At x={x} y={y}><Sides on={false} />{n && <A c={`s${n}`}><Sides on /></A>}</At>
)
// LiDAR から見えない向き（機体の後ろの扇）
const Fan = () => <path d="M0 0L-92 -46A103 103 0 0 0 -92 46Z" fill={MAP_COST} opacity=".7" />
const Cross = ({ x, y }) => <path d={`M${x - 22} ${y - 22}L${x + 22} ${y + 22}M${x + 22} ${y - 22}L${x - 22} ${y + 22}`} stroke={INK} strokeWidth="9" />
const Marker = ({ x }) => <path d={`M${x} 42V130`} stroke={INK} strokeWidth="3.5" strokeDasharray="9 7" />
const WrenchCard = ({ x }) => <><Card x={x} y={32} w={116} h={136} rx={8} /><Wrench x={x + 55} y={103} k={1.05} /></>

export const MENU = {
  end: () => (
    <>
      <rect x="32" y="40" width="138" height="120" fill={PAPER} stroke={INK} strokeWidth="3" /><rect x="50" y="58" width="102" height="84" fill={MAP_FREE} stroke={MAP_OCCUPIED} strokeWidth="5" /><Robot x={101} y={100} />
      <A c="s1"><Arrow x={184} y={100} w={44} /></A><A c="s2"><Tiles x={240} y={40} /></A>
    </>
  ),
  menuBack: () => (
    <><Card x={24} y={40} w={148} h={120} /><Card x={42} y={56} w={112} h={38} /><Card x={42} y={106} w={112} h={38} /><A c="s1"><Arrow x={184} y={100} w={44} /></A><A c="s2"><Tiles x={240} y={40} /></A></>
  ),
  checkEnd: () => (
    <><CheckRows x={14} mark={(i, x, y) => (i < 2 ? <Tick x={x} y={y} k={0.85} /> : <Dash x={x} y={y} />)} /><A c="s1"><Arrow x={193} y={100} w={38} /></A><A c="s2"><Tiles x={246} y={40} /></A></>
  ),
  // ---- メインメニュー・接続確認 ----
  openField: () => <OpenTiles from={<Home k={1.4} />} items={[[<Pin key="p" n={1} x={-6} k={1.2} />, '試験準備'], [<Robot key="r" />, '試験（当日）']]} />,
  openDrive: () => (
    <OpenTiles from={<Robot k={1.35} />} items={[
      [<Person key="p" />, '追従'], [<Stick key="s" k={0.7} />, '手動'],
      [<g key="t"><Way d="M-55 22L0 -22L55 22" w={7} /><Start x={-55} y={22} /></g>, '教示'], [<g key="g"><Way d="M-55 0H55" w={7} /><Goal x={55} y={0} /><Robot x={-12} /></g>, '再生'],
    ]} />
  ),
  openMaint: () => <OpenTiles from={<Wrench x={-2} y={2} k={0.85} />} items={[[<Tick key="c" k={2} />, '始業点検'], [<Ruler key="r" x={-30} y={-13} w={60} />, '校正']]} />,
  auto: () => (
    <>
      <Robot x={75} y={100} k={1.6} />
      <A c="s1"><Card x={148} y={26} w={236} h={148} rx={10} /><T x={266} y={74} s={23}>許可しますか</T></A>
      <A c="s2"><Card x={164} y={102} w={96} h={52} /><T x={212} y={135} s={21}>しない</T><Card x={272} y={102} w={96} h={52} /><T x={320} y={135} s={21}>する</T></A>
    </>
  ),
  settings: () => <><Gear x={95} y={100} k={1.7} /><Slider y={50} from={220} to={320} /><Slider y={100} from={340} to={245} /><Slider y={150} from={220} to={300} /></>,
  shutdown: () => (
    <>
      <A c="s1"><Card x={24} y={24} w={210} h={152} rx={10} /></A>
      <A c="s2">
        <rect x="44" y="44" width="62" height="48" fill={MAP_FREE} stroke={MAP_OCCUPIED} strokeWidth="5" /><Way d="M46 146L75 116L104 142" />
        <path d="M124 68H212M124 131H212" stroke={SOFT} strokeWidth="9" />
      </A>
      <A c="s3"><Arrow x={244} y={100} w={38} /><At x={338} y={100}><circle r="42" fill={INK} /><path d="M-13 -15a20 20 0 1 0 26 0M0 -26V-3" stroke={PAPER} strokeWidth="7" fill="none" /></At></A>
    </>
  ),
  connect: () => (
    <>
      <path d="M92 102H122M198 102H310" stroke={INK} strokeWidth="5" /><Device x={16} name="画面" /><Device x={122} name="PC" /><Robot x={330} y={102} k={1.5} />
      <A c="s1"><Good x={54} y={48} k={0.85} /></A><A c="s2"><Good x={160} y={48} k={0.85} /></A><A c="s3"><Good x={330} y={40} k={0.85} /></A>
    </>
  ),
  prepare: () => (
    <>
      <A c="gr" sx={0.35} o={[30, 100]}><path d="M30 32H372V168H30Z" fill={MAP_FREE} stroke={MAP_OCCUPIED} strokeWidth="7" /></A>
      <A c="s1"><Home x={70} y={90} k={1.1} /></A><A c="s2"><Pin x={200} y={78} r={-90} n={1} /></A><A c="s3"><Pin x={322} y={78} r={-90} n={2} /></A>
      <A c="go" x={-190}><Robot x={320} y={134} k={1.05} /></A>
    </>
  ),
  testDay: () => (
    <>
      <Room /><Home x={62} y={135} /><Pin x={195} y={66} r={-90} n={1} /><Pin x={330} y={66} r={-90} n={2} />
      <Way c="dr" d="M115 137H330" /><A c="go" x={-215}><Robot x={330} y={137} k={1.1} /></A>
    </>
  ),
  toMenu: () => <><Card x={24} y={40} w={148} h={120} /><Good x={98} y={100} k={1.6} /><A c="s1"><Arrow x={184} y={100} w={44} /></A><A c="s2"><Tiles x={240} y={40} /></A></>,

  // ---- 点検・故障診断・校正 ----
  check: () => (
    <>
      <CheckRows on={0} mark={(i, x, y) => (i ? <Dash x={x} y={y} /> : <><A c="h3"><Dash x={x} y={y} /></A><A c="s3"><Tick x={x} y={y} k={0.85} /></A></>)} />
      <Robot x={300} y={100} k={1.6} /><A c="h3"><A c="go" x={-90}><path d="M345 40V160" stroke={SEL} strokeWidth="7" /></A></A>
    </>
  ),
  checkStop: () => (
    <>
      <CheckRows on={0} mark={(i, x, y) => <Dash x={x} y={y} />} />
      <Card x={235} y={82} w={145} h={36} /><A c="h3"><A c="gr" sx={0.05} o={[238, 100]}><rect x="238" y="85" width="85" height="30" fill={SEL} /></A></A><A c="s3"><Cross x={307} y={100} /></A>
    </>
  ),
  toFix: () => (
    <>
      <CheckRows mark={(i, x, y) => (i === 1 ? <Bad x={x} y={y} k={0.6} /> : <Tick x={x} y={y} k={0.85} />)} />
      <A c="s1"><Arrow x={211} y={78} w={42} /></A><A c="s2"><WrenchCard x={264} /></A>
    </>
  ),
  toCheck: () => (
    <>
      <WrenchCard x={22} /><A c="s1"><Arrow x={148} y={78} w={44} /></A>
      <A c="s2"><CheckRows x={204} on={1} mark={(i, x, y) => (i === 1 ? <T x={x} y={y + 9} s={26}>?</T> : <Tick x={x} y={y} k={0.85} />)} /></A>
    </>
  ),
  tickList: () => [0, 1, 2].map((i) => (
    <g key={i}>
      <rect x="50" y={28 + i * 52} width="38" height="38" rx="5" fill={PAPER} stroke={INK} strokeWidth="3.5" /><path d={`M108 ${47 + i * 52}H${[340, 300, 325][i]}`} stroke={SOFT} strokeWidth="10" strokeLinecap="round" />
      {i < 2 && <A c={i ? 's3' : 's1'}><Tick x={69} y={48 + i * 52} k={1.2} color={INK} /></A>}
    </g>
  )),
  calib: () => (
    <>
      <Marker x={78} /><Marker x={331} /><Ruler x={78} y={142} w={253} /><A c="s3"><Good x={366} y={40} k={0.9} /></A><A c="go" x={-190}><Robot x={300} y={92} k={1.25} /></A>
    </>
  ),
  calibSteps: () => (
    <>
      <path d="M66 48H336" stroke={INK} strokeWidth="3" />
      {[1, 2, 3, 4].map((n) => <g key={n}><circle cx={90 * n - 24} cy="48" r="24" fill={PAPER} stroke={INK} strokeWidth="3" /><T x={90 * n - 24} y={57} s={25}>{n}</T></g>)}
      <A c="h2"><circle cx="66" cy="48" r="24" fill={INK} /><T x={66} y={57} s={25} fill={PAPER}>1</T></A><A c="s2"><circle cx="156" cy="48" r="24" fill={INK} /><T x={156} y={57} s={25} fill={PAPER}>2</T></A>
      <Ruler x={60} y={156} w={281} /><A c="go2" x={-200}><Robot x={300} y={120} /></A>
    </>
  ),
  calibStop: () => (
    <>
      <Ruler x={70} y={142} w={260} /><A c="h3"><Marker x={327} /></A><A c="s3"><Cross x={300} y={92} /></A><A c="go" x={-90}><Robot x={190} y={92} k={1.3} /></A>
    </>
  ),
  history: () => (
    <>
      <At x={75} y={100}><circle r="46" fill={PAPER} stroke={INK} strokeWidth="5" /><path d="M0 -28V0L20 14" stroke={INK} strokeWidth="6" fill="none" /></At>
      {[['12/20', '1.02'], ['11/08', '0.98'], ['10/15', '1.00']].map(([day, v], i) => (
        <A key={day} c={`s${i + 1}`}><Row x={150} y={20 + i * 56} w={226} h={46}><T x={58} y={31} s={23}>{day}</T><T x={170} y={31} s={24}>{v}</T></Row></A>
      ))}
    </>
  ),
  historyClose: () => (
    <>
      <Ruler x={70} y={142} w={260} /><Marker x={327} /><Robot x={110} y={92} k={1.3} />
      <A c="h2"><Card x={50} y={16} w={302} h={168} rx={8} /><path d="M78 60H250M78 100H320M78 140H270" stroke={SOFT} strokeWidth="11" /><path d="M312 34L334 56M334 34L312 56" stroke={INK} strokeWidth="5.5" /></A>
    </>
  ),

  // ---- 設定 ----
  // 下の段は「変えた理由」の選択肢（1 つ選ぶと反転する。D164）
  settingSave: () => (
    <>
      <Card x={180} y={26} w={202} h={148} rx={8} /><Slider y={60} from={220} to={320} /><Slider y={100} from={330} to={250} />
      {[194, 256, 318].map((x) => <rect key={x} x={x} y={132} width="50" height="28" rx="14" fill={PAPER} stroke={INK} strokeWidth="3" />)}
      <A c="s2"><rect x={256} y={132} width="50" height="28" rx="14" fill={SEL} stroke={INK} strokeWidth="3" /></A>
      <Gear x={88} y={100} k={1.5} /><A c="s3"><Good x={130} y={58} /></A>
    </>
  ),
  settingsBack: () => <><Card x={24} y={40} w={148} h={120} /><Gear x={98} y={100} k={1.4} /><A c="s1"><Arrow x={184} y={100} w={44} /></A><A c="s2"><Tiles x={240} y={40} /></A></>,
  speedLevels: () => (
    <>
      {[['低速', 75, 45], ['中速', 201, 85], ['高速', 327, 130]].map(([name, x, h]) => (
        <g key={name}><A c="gr" sy={0.3} o={[0, 156]}><rect x={x - 32} y={156 - h} width="64" height={h} fill={SEL} /></A><T x={x} y={184} s={22}>{name}</T></g>
      ))}
      <path d="M30 157H372" stroke={INK} strokeWidth="4" />
    </>
  ),
  fitMap: () => (
    <>
      <path d="M50 30H352V170H50Z" fill={MAP_FREE} stroke={MAP_OCCUPIED} strokeWidth="7" />
      <A c="tn" r={16} o={[201, 100]}><path d="M58 38H344V162H58Z" fill="none" stroke={INK} strokeWidth="6" strokeDasharray="1 12" strokeLinecap="round" /><Robot x={201} y={100} k={1.4} /></A>
    </>
  ),
  sounds: () => (
    <>
      <Screen x={24} y={46} w={120} h={108}><Speaker x={62} y={54} /></Screen><A c="s1"><Waves x={158} y={100} k={1.2} /></A><Robot x={270} y={100} k={1.7} /><A c="s2"><Waves x={325} y={100} k={1.4} /></A>
    </>
  ),
  screenLook: () => (
    <A c="tn" r={90} o={[201, 100]}><Screen x={106} y={38} w={190} h={124}><T x={56} y={80} s={50}>あ</T><path d="M96 46H168M96 68H168M96 90H142" stroke={SOFT} strokeWidth="9" /></Screen></A>
  ),
  fontSize: () => <Screen x={71} y={20} w={260} h={160}><A c="h2"><T x={130} y={92} s={32}>あア字</T></A><A c="s2"><T x={130} y={102} s={62}>あア字</T></A></Screen>,
  linkCamera: () => (
    <>
      <Screen x={24} y={42} w={140} h={116}><A c="s3"><rect x="8" y="8" width="124" height="100" fill={SOFT} /><Board x={55} y={24} /></A></Screen>
      <path className="ha-an ha-dr" d="M284 100H172" pathLength="1" stroke={INK} strokeWidth="6" />
      <At x={334} y={100}><rect x="-44" y="-30" width="88" height="62" rx="8" fill={INK} /><rect x="-18" y="-42" width="36" height="16" fill={INK} /><circle r="19" fill={PAPER} /></At>
    </>
  ),
  faultLog: () => [['14:20', 270], ['11:05', 300], ['09:48', 245]].map(([t, w], i) => (
    <A key={t} c={`s${i + 1}`}><Row x={40} y={20 + i * 56} w={322} h={46}><Bad x={30} y={23} k={0.65} /><T x={94} y={31} s={23}>{t}</T><path d={`M146 23H${w}`} stroke={SOFT} strokeWidth="9" /></Row></A>
  )),
  blind: () => <><A c="s1"><At x={195} y={100} k={1.35}><Fan /></At></A><Robot x={195} y={100} k={1.7} /><A c="s2"><T x={315} y={94} s={23}>後ろの灰色は</T><T x={315} y={124} s={23}>見ない所</T></A></>,
  toBlind: () => (
    <>
      <Gear x={70} y={100} k={1.5} /><A c="s1"><Arrow x={128} y={100} w={46} /></A><A c="s2"><Card x={186} y={24} w={196} h={152} rx={8} /><At x={318} y={100}><Fan /></At><Robot x={318} y={100} k={1.2} /></A>
    </>
  ),
  switchOn: () => <><Gear x={105} y={100} k={1.5} /><At x={270} y={100} k={1.8}><Switch x={0} y={0} n={2} /></At></>,
  switchList: () => [0, 1, 2].map((i) => (
    <g key={i}><path d={`M40 ${45 + i * 55}H${[230, 200, 245][i]}`} stroke={INK} strokeWidth="9" strokeLinecap="round" /><Switch x={325} y={45 + i * 55} n={[1, 0, 3][i]} /></g>
  )),
  helpTip: () => (
    <>
      <Card x={141} y={138} w={120} h={46} /><path d="M164 161H238" stroke={SOFT} strokeWidth="9" />
      <A c="s2"><Card x={91} y={16} w={220} h={92} rx={8} /><path d="M111 38H205" stroke={INK} strokeWidth="9" /><path d="M111 64H291M111 88H250" stroke={SOFT} strokeWidth="8" /><path d="M188 107L201 127L214 107" fill={PAPER} stroke={INK} strokeWidth="3" /></A>
    </>
  ),
  chimeTest: () => <><Robot x={140} y={100} k={2} /><A c="s1"><Waves x={208} y={100} k={1.5} /></A><A c="s2"><Waves x={256} y={100} k={2.4} /></A></>,
  chimeManual: () => (
    <>
      <Stick x={88} y={100} k={1.2}><A c="go" x={-28}><Knob x={28} /></A></Stick><A c="go" x={-90}><Robot x={280} y={100} k={1.3} /><Waves x={326} y={100} k={1.3} /></A>
    </>
  ),
}
