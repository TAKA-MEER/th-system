// parts/helpArt/scenesPrep.jsx — 試験準備と地図の道具の絵。
// 見本（docs/plan/spec/img/help-sample.html）にある絵は、場面と動きを移してある（機体・ピンの形と色は §6.1）。
import {
  A, At, Arrow, Block, Board, Card, Caution, Finger, Folder, Good, Home, LRoom, Num, Person, Pin, Ring, Robot, Room, Row,
  T, Trace, Trash, Way, INK, LOOP_PX, MAP_COST, MAP_FREE, MAP_OCCUPIED, MAP_PIN, PAPER, SEL, SOFT,
} from './kit.jsx'
import PlacePinMark from '../PlacePinMark.jsx'

// 順番を決める 3 つの盤の場所（x, y, 向き）
const P3 = [[80, 124, 90], [201, 72, -90], [322, 124, 90]]
const LINE12 = 'M110 111L171 85'
const LINE23 = 'M231 85L292 111'
const pinAt = (i, p) => <Pin x={P3[i][0]} y={P3[i][1]} r={P3[i][2]} k={1.4} {...p} />
const numAt = (i, n) => <At x={P3[i][0]} y={P3[i][1]} k={1.4}><Num>{n}</Num></At>

// 作っている地図の 1 枚
function MapSheet({ children }) {
  return (
    <>
      <rect x="60" y="50" width="140" height="100" fill={MAP_FREE} stroke={MAP_OCCUPIED} strokeWidth="6" />
      {children ?? <><Home x={98} y={114} k={1.1} /><Pin x={145} y={84} n={1} k={1.1} /></>}
    </>
  )
}
function BoltTile({ sel }) {
  return (
    <>
      <rect x="-34" y="-34" width="68" height="68" rx="6" fill={sel ? PAPER : MAP_PIN} stroke={MAP_PIN} strokeWidth="5" />
      <path d="M7 -22L-12 5H1L-6 24L14 -5H1Z" fill={sel ? MAP_PIN : PAPER} />
    </>
  )
}
// 回る順の入れ替え。dir=-1 で選んだ盤を 1 つ前へ、1 で 1 つ後ろへ
function Reorder({ dir }) {
  const to = 201 + dir * 110
  return (
    <>
      {[91, 201, 311].map((x, i) => <T key={x} x={x} y={40} s={28}>{i + 1}</T>)}
      <path d="M45 54H357" stroke={SOFT} strokeWidth="3" />
      <At x={201 - dir * 110} y={112}><BoltTile /></At>
      <A c="go" x={dir * 110}><At x={201} y={112}><BoltTile /></At></A>
      <A c="go" x={-dir * 110}><At x={to} y={112}><BoltTile sel /></At></A>
      <A c="s3"><Arrow x={201 + dir * 15} y={174} r={dir < 0 ? 180 : 0} w={80} /></A>
    </>
  )
}
// 登録したピンは機体の下に立つ。機体を手前に描くので、ピンを機体より大きくして見えるようにする
const HOME_AT = [112, 108]

// 斜めから見た箱（x・y＝手前の角。w・d＝横と奥の張り出し、h＝高さ）。面ごとに濃さを変える
function Prism({ x, y, w, d, h, color }) {
  return (
    <g fill={color} stroke={INK} strokeWidth="1.5" strokeLinejoin="round">
      <path d={`M${x} ${y}l${-w} ${-d}v${-h}l${w} ${d}Z`} />
      <path d={`M${x} ${y}l${w} ${-d}v${-h}l${-w} ${d}Z`} />
      <path d={`M${x} ${y - h}l${-w} ${-d}l${w} ${-d}l${w} ${d}Z`} />
      <path d={`M${x} ${y}l${w} ${-d}v${-h}l${-w} ${d}Z`} fill={INK} fillOpacity=".25" stroke="none" />
      <path d={`M${x} ${y - h}l${-w} ${-d}l${w} ${-d}l${w} ${d}Z`} fill={PAPER} fillOpacity=".35" stroke="none" />
    </g>
  )
}

export const PREP = {
  // ---- 手順の案内の帯（135 × 67 px ほど）にも出す 4 枚 ----
  home: () => (
    <>
      <Room /><A c="s2"><Home x={HOME_AT[0]} y={HOME_AT[1]} k={2.7} /></A><Robot x={HOME_AT[0]} y={HOME_AT[1]} r={-90} k={1.35} />
      <T x={274} y={108} s={21}>試験を始める場所</T>
    </>
  ),
  panel: () => (
    <>
      <Room /><Board x={346} y={62} k={1.1} /><T x={325} y={48} s={21}>地点</T>
      <A c="s3"><Pin x={246} y={108} k={2.6} /><T x={182} y={124} s={46}>1</T></A><A c="go" x={-165}><Robot x={246} y={108} k={1.35} /></A>
    </>
  ),
  order: () => (
    <>
      <Room />{pinAt(0)}{pinAt(1)}{pinAt(2)}
      <A c="s2"><Way d={LINE12} w={7} /></A><A c="s3"><Way d={LINE23} w={7} /></A>
      <A c="s1">{numAt(0, 1)}</A><A c="s2">{numAt(1, 2)}</A><A c="s3">{numAt(2, 3)}</A>
    </>
  ),
  save: () => <><Folder /><A c="sv" o={[130, 100]}><MapSheet /></A><A c="s3"><Good /></A></>,

  // ---- 試験準備のボタン ----
  ret: () => <><Room /><Home x={75} y={104} /><Way d="M104 100H320" dash /><A c="go" x={190}><Robot x={130} y={100} r={180} /></A></>,
  brake: () => (
    <>
      <Room /><Block x={310} y={60} />
      <A c="s3"><path d="M241 100H308" stroke={INK} strokeWidth="3.5" /><T x={275} y={86} s={20}>止まる</T></A><A c="go" x={-140}><Robot x={215} y={100} /></A>
    </>
  ),
  person: () => <><Room /><Person x={290} y={105} /><A c="s2"><Ring x={290} y={100} r={54} /></A><Robot x={100} y={100} /></>,
  method: () => (
    <>
      <Robot x={70} y={52} /><Person x={200} y={58} k={0.8} />
      <rect x="290" y="28" width="84" height="110" fill={MAP_FREE} stroke={MAP_OCCUPIED} strokeWidth="5" />
      <A c="s1"><Pin x={66} y={116} /></A><A c="s2"><Pin x={196} y={116} /></A>
      <A c="s3"><Pin x={322} y={62} /><Finger x={334} y={78} /></A>
      <T x={68} y={172} s={18}>機体の場所</T><T x={200} y={172} s={18}>人の立つ場所</T><T x={332} y={172} s={18}>地図を押す</T>
    </>
  ),
  startMap: () => (
    <>
      <A c="gr" sx={0.3} o={[30, 100]}><path d="M30 38H370V162H30Z" fill={MAP_FREE} stroke={MAP_OCCUPIED} strokeWidth="7" /></A>
      <A c="go" x={-235}><Robot x={315} y={100} k={1.15} /></A>
    </>
  ),
  resume: () => (
    <>
      <Folder small />
      <A c="op" x={-150} y={25} o={[230, 100]}>
        <rect x="165" y="40" width="130" height="120" fill={MAP_FREE} stroke={MAP_OCCUPIED} strokeWidth="6" />
        <Home x={205} y={122} /><Pin x={240} y={76} n={1} />
      </A>
      <A c="s3"><path d="M298 40H380V160H298" fill="none" stroke={MAP_OCCUPIED} strokeWidth="6" strokeDasharray="11 8" /><path d="M339 80V120M319 100H359" stroke={INK} strokeWidth="6" /></A>
    </>
  ),
  resetAll: () => (
    <>
      <Trash x={345} y={110} />
      <A c="tr" x={215} y={5} o={[130, 100]}><MapSheet /></A><A c="s3"><MapSheet><Robot x={130} y={100} /></MapSheet></A>
    </>
  ),
  redo: () => (
    <>
      <Room />{pinAt(0)}{pinAt(1)}{pinAt(2)}<A c="h2"><Way d={LINE12} w={7} />{numAt(0, 1)}{numAt(1, 2)}</A>
    </>
  ),
  orderDone: () => (
    <>
      <Room />{pinAt(0, { n: 1 })}{pinAt(1, { n: 2 })}{pinAt(2)}<Way d={LINE12} w={7} />
      <A c="s1"><Way d={LINE23} w={7} />{numAt(2, 3)}</A><A c="s2"><Good x={338} y={56} /></A>
    </>
  ),
  orderCancel: () => (
    <>
      <Room />{pinAt(0)}{pinAt(1)}{pinAt(2)}
      <A c="h2"><Way d={LINE23} w={7} />{numAt(1, 2)}{numAt(2, 1)}</A><A c="s2">{numAt(0, 1)}{numAt(1, 2)}{numAt(2, 3)}</A>
    </>
  ),
  regCancel: () => <><Room /><A c="h2"><Pin x={245} y={100} ghost k={1.5} /></A><Robot x={110} y={100} k={1.2} /></>,
  retreat: () => (
    <>
      <Room /><Block x={330} y={22} w={49} h={156} /><Pin x={180} y={92} ghost /><A c="go" x={102}><Pin x={180} y={92} n={1} /></A>
      <A c="s3"><path d="M222 146H324M234 137L222 146L234 155M312 137L324 146L312 155" stroke={INK} strokeWidth="4" fill="none" /></A>
    </>
  ),
  nearPlace: () => (
    <>
      <Room /><Block x={330} y={22} w={49} h={156} /><Pin x={282} y={100} n={1} />
      <A c="s3"><Caution x={205} y={50} k={0.85} /></A><A c="go" x={-110}><Robot x={205} y={110} k={1.1} /></A>
    </>
  ),
  tapPlace: () => (
    <>
      <Room />
      <A c="h3">
        <A c="tn" r={70} o={[180, 120]}>
          <At x={180} y={120} k={1.15}><PlacePinMark kind="PANEL" deg={-90} upright={0} half={27} handle={[0, -62]} testId="art" /></At>
          <Finger x={200} y={54} />
        </A>
      </A>
      <A c="s3"><Pin x={180} y={120} r={-90} k={1.25} n={1} /></A>
    </>
  ),
  rename: () => (
    <>
      <Room /><Pin x={190} y={78} n={1} k={1.4} />
      <A c="h2"><T x={201} y={148} s={28}>地点 1</T></A><A c="s2"><T x={201} y={148} s={28}>北の扉</T></A>
    </>
  ),
  reregister: () => (
    <>
      <Room /><A c="s1"><Pin x={90} y={72} ghost r={90} k={1.2} /></A><A c="go" x={-180} y={-40}><Pin x={270} y={112} k={2.2} /></A><Robot x={270} y={112} k={1.1} />
    </>
  ),
  pinDelete: () => (
    <>
      <Room w={250} /><Pin x={75} y={130} n={1} /><Trash x={338} y={105} /><A c="tr" x={163} y={15} o={[175, 80]}><Pin x={175} y={80} n={2} k={1.4} /></A>
    </>
  ),
  orderPrev: () => <Reorder dir={-1} />,
  orderNext: () => <Reorder dir={1} />,
  closeCard: () => (
    <>
      <Room /><Pin x={110} y={100} n={1} k={1.2} />
      <A c="h2"><Card x={175} y={48} w={170} h={104} /><path d="M192 74H280M192 100H328M192 126H300" stroke={SOFT} strokeWidth="8" /><path d="M308 62L326 80M326 62L308 80" stroke={INK} strokeWidth="5" /></A>
    </>
  ),

  // ---- 地図の道具 ----
  rotl: () => <A c="rt" o={[201, 100]}><LRoom /></A>,
  rotr: () => <A c="rr" o={[201, 100]}><LRoom /></A>,
  all: () => <A c="zo" o={[120, 100]}><LRoom /><Home x={122} y={124} /><Pin x={270} y={118} n={1} /></A>,
  follow: () => (
    <>
      <A c="ml">
        <path d={`M-20 60H540M-20 140H540${[0, 1, 2, 3, 4].map((i) => `M${10 + i * LOOP_PX} 60V30`).join('')}`} stroke={MAP_OCCUPIED} strokeWidth="7" />
      </A>
      <rect x="146" y="36" width="110" height="128" fill="none" stroke={INK} strokeWidth="4" /><Robot x={201} y={100} />
    </>
  ),
  inh: () => (
    <>
      <Room /><A c="s1"><path d="M24 22H378V178H24ZM62 60V140H340V60Z" fill={MAP_COST} fillRule="evenodd" opacity=".55" /><T x={130} y={50} s={20}>機体が通れない</T></A>
      <Robot x={200} y={100} />
    </>
  ),
  camColor: () => (
    <>
      <Room />
      <A c="s1"><path d="M24 22H190V178H24Z" fill="#ddd0c2" /><path d="M190 22H378V178H190Z" fill="#c6d2dd" /><rect x="286" y="50" width="54" height="100" fill="#c9b7a6" /></A>
      <Robot x={130} y={100} />
    </>
  ),
  legend: () => (
    <>
      <Room /><Home x={55} y={145} /><Pin x={344} y={60} n={1} r={-90} />
      <A c="s1"><Card x={90} y={26} w={226} h={148} rx={8} /><Home x={130} y={70} /><Pin x={124} y={132} n={1} /><T x={175} y={74} s={24} a="start">待機場所</T><T x={175} y={141} s={24} a="start">地点</T></A>
    </>
  ),
  speed: () => (
    <>
      <path d="M20 100H382" stroke={SOFT} strokeWidth="3" /><T x={45} y={35} s={20}>低速</T><T x={45} y={125} s={20}>中速</T>
      <A c="go" x={-70}><Robot x={150} y={60} /></A><A c="go" x={-270}><Robot x={350} y={150} /></A>
    </>
  ),
  routeDelete: () => (
    <>
      <Row x={40} y={32}><Trace v={0} /></Row><rect x="40" y="82" width="150" height="36" rx="5" fill="none" stroke={SOFT} strokeWidth="3" strokeDasharray="8 6" />
      <Row x={40} y={132}><Trace v={2} /></Row><Trash x={325} y={100} />
      <A c="tr" x={210} o={[115, 100]}><Row x={40} y={82} on><Trace v={1} color={PAPER} /></Row></A>
    </>
  ),
  routeRestore: () => (
    <>
      <Row x={40} y={32}><Trace v={0} /></Row><rect x="40" y="82" width="150" height="36" rx="5" fill="none" stroke={SOFT} strokeWidth="3" strokeDasharray="8 6" />
      <Row x={40} y={132}><Trace v={2} /></Row><Trash x={325} y={100} />
      <A c="op" x={210} o={[115, 100]}><Row x={40} y={82} on><Trace v={1} color={PAPER} /></Row></A>
    </>
  ),

  // ---- 3D 表示（§6.1 F-75）---- 平面の地図 → 斜めから見た地図／つまみを左へ → 上が切れる
  cube3d: () => (
    <>
      <A c="h1"><Room /><rect x="90" y="50" width="46" height="46" fill="#a98f7c" /><rect x="260" y="90" width="70" height="40" fill="#8fa3b5" /></A>
      <A c="s1">
        <path d="M201 34L386 106L201 188L16 106Z" fill={MAP_FREE} stroke={MAP_OCCUPIED} strokeWidth="6" strokeLinejoin="round" />
        <Prism x={130} y={118} w={36} d={16} h={88} color="#a98f7c" /><Prism x={262} y={136} w={46} d={20} h={42} color="#8fa3b5" />
      </A>
    </>
  ),
  slider: () => (
    <>
      <path d="M40 170H215" stroke={MAP_OCCUPIED} strokeWidth="5" />
      <Prism x={125} y={166} w={44} d={19} h={62} color="#a98f7c" />
      <A c="h2"><Prism x={125} y={104} w={44} d={19} h={62} color="#a98f7c" /></A>
      <path d="M250 100H372" stroke={SOFT} strokeWidth="9" strokeLinecap="round" />
      <A c="go2" x={58}><circle cx="311" cy="100" r="16" fill={SEL} stroke={INK} strokeWidth="2.5" /></A>
    </>
  ),
}
