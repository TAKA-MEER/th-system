// parts/helpArt/scenesRun.jsx — 走らせる画面（追従・手動・教示・教示再生・試験）の絵。
import {
  A, At, Arrow, Block, Board, Card, Folder, Goal, Good, Halt, Knob, Home, Lock, Person, Pin, Ring, Robot, Room, Row, Screen, Spot,
  Start, Stick, T, Trace, Way, INK, MAP_FREE, MAP_GO, MAP_OCCUPIED, MAP_SCAN, MAP_WARN, OK, PAPER, SEL, SOFT,
} from './kit.jsx'

// 角のある経路と、角で向きを変えて走る機体（ha-l2・ha-dl）。上へ走ってから右へ。
// 機体の三角は正三角形に近く、斜めを向くと前が読みにくいので、絵の経路は縦と横だけにする。
const BEND = 'M75 142V62H315'
const BEND_D = 240 / 320 // 角に着いたとき、まだ引いていない割合
const Bender = () => (
  <A c="l2" x={-240} y={80} x2={-240} y2={0}><At x={315} y={62}><A c="l2r" r={-90}><Robot k={1.1} /></A></At></A>
)
const Question = ({ x, y }) => (
  <g><rect x={x - 22} y={y - 22} width="44" height="44" fill="none" stroke={SOFT} strokeWidth="4" strokeDasharray="8 5" /><T x={x} y={y + 9} s={26} fill={SEL}>?</T></g>
)
// 盤の前の機体と、開いた画面
const AtBoard = () => (
  <><rect x="24" y="18" width="180" height="164" fill={MAP_FREE} stroke={MAP_OCCUPIED} strokeWidth="7" /><Board x={164} y={62} /><Robot x={104} y={98} k={1.15} /></>
)
const Opened = ({ children }) => <A c="s2"><Screen x={228} y={39} w={150} h={122}>{children}</Screen></A>
const Bars = () => <path d="M35 96V72M62 96V42M89 96V58M116 96V32" stroke={INK} strokeWidth="14" />
const Climber = () => <A c="go" y={78}><Robot x={115} y={62} r={-90} k={1.15} /></A> // スティックに合わせて前へ
const PushRight = ({ x, y, k }) => <Stick x={x} y={y} k={k}><A c="go" x={-28}><Knob x={28} /></A></Stick>

export const RUN = {
  halt: () => (
    <>
      <Room /><Way d="M60 110H305" dash /><Pin x={325} y={110} n={1} />
      <A c="s3"><Halt x={190} y={54} k={0.9} /></A><A c="go" x={-115}><Robot x={190} y={110} /></A>
    </>
  ),
  drive: () => <><Room /><Way c="dr" d="M70 100H300" /><A c="go" x={-230}><Robot x={310} y={100} k={1.3} /></A></>,
  resumeRun: () => (
    <>
      <Room /><Way d="M50 110H175" /><Way c="dr2" d="M175 110H280" /><Pin x={340} y={110} n={1} />
      <A c="h2"><Halt x={175} y={52} k={0.9} /></A><A c="go2" x={-105}><Robot x={280} y={110} /></A>
    </>
  ),
  replayRun: () => <><Room /><Way d={BEND} dash /><Way c="dl" path={BEND} d={BEND_D} /><Start x={75} y={142} /><Goal x={315} y={62} /><Bender /></>,
  toggle: () => (
    <>
      <Card x={36} y={20} w={330} h={62} /><path d="M201 20V82" stroke={INK} strokeWidth="3" />
      <T x={118} y={59} s={24}>停止する</T><T x={284} y={59} s={24}>走行する</T>
      <A c="h3"><rect x="38" y="22" width="162" height="58" rx="4" fill={INK} /><T x={118} y={59} s={24} fill={PAPER}>停止する</T></A>
      <A c="s3"><rect x="202" y="22" width="162" height="58" rx="4" fill={OK} /><T x={284} y={59} s={24} fill={PAPER}>走行する</T></A>
      <path d="M30 174H372" stroke={SOFT} strokeWidth="4" /><A c="go" x={-190}><Robot x={250} y={140} k={1.1} /></A>
    </>
  ),
  stick: () => (
    <>
      <Room w={190} /><Climber />
      <A c="s1"><Stick x={305} y={100} k={1.35}><A c="go" y={28}><Knob y={-28} /></A></Stick></A>
    </>
  ),
  routeSave: () => (
    <>
      <Folder />
      <A c="sv" o={[130, 100]}><rect x="60" y="50" width="140" height="100" fill={MAP_FREE} stroke={MAP_OCCUPIED} strokeWidth="6" /><Way d="M82 128L125 78L176 112" w={6} /><Start x={82} y={128} /><Goal x={176} y={112} /></A>
      <A c="s3"><Good /></A>
    </>
  ),
  abort: () => (
    <>
      <Room /><Pin x={325} y={110} n={1} /><A c="h3"><Way d="M60 110H290" dash /><Ring x={330} y={110} r={38} /></A>
      <A c="s3"><Halt x={190} y={54} k={0.9} /></A><A c="go" x={-115}><Robot x={190} y={110} /></A>
    </>
  ),
  reroute: () => (
    <>
      <Room /><path d="M75 142H315V62" fill="none" stroke={SOFT} strokeWidth="5" strokeDasharray="10 7" />
      <circle cx="201" cy="142" r="34" fill={MAP_WARN} /><Block x={181} y={122} w={40} h={40} />
      <Way c="dl" path={BEND} d={BEND_D} /><Goal x={315} y={62} /><Bender />
    </>
  ),
  nextPanel: () => (
    <>
      <Room /><Pin x={80} y={68} r={-90} n={1} visited /><Pin x={215} y={68} r={-90} n={2} /><Pin x={335} y={68} r={-90} n={3} />
      <A c="s1"><Ring x={215} y={62} r={35} /></A><Way c="dr" d="M80 136H215" /><A c="go" x={-135}><Robot x={215} y={136} k={1.1} /></A>
    </>
  ),
  goPin: () => (
    <>
      <Room /><Pin x={325} y={100} n={1} /><A c="s1"><Ring x={332} y={100} r={39} /></A>
      <Way c="dr2" d="M85 100H245" /><A c="go2" x={-160}><Robot x={245} y={100} k={1.15} /></A>
    </>
  ),
  summon: () => (
    <>
      <Room /><Spot x={225} y={120} line={false} /><A c="go" x={-105} y={40}><Person x={330} y={75} k={0.95} /></A><A c="go2" x={-150}><Robot x={225} y={120} k={1.2} /></A>
    </>
  ),
  record: () => (
    <>
      <Room /><A c="s1"><Spot x={120} y={128} line={false} /></A><A c="s3"><Arrow x={140} y={128} w={84} /></A><A c="go2" x={-140}><Person x={260} y={98} /></A>
    </>
  ),
  measure: () => <><AtBoard /><A c="s1"><Halt x={104} y={48} k={0.75} /></A><Opened><Bars /></Opened></>,
  measureOpen: () => <><AtBoard /><Opened><Bars /></Opened></>,
  camera: () => (
    <>
      <AtBoard />
      <A c="s1"><At x={104} y={46}><rect x="-22" y="-13" width="44" height="29" rx="4" fill={INK} /><circle cy="1" r="8" fill={PAPER} /></At></A>
      <Opened><rect x="8" y="8" width="134" height="106" fill={SOFT} /><Board x={57} y={24} k={1.1} /></Opened>
    </>
  ),
  unstop: () => (
    <>
      <Room /><A c="h2"><Lock x={300} y={90} k={1.5} /><Halt x={130} y={46} k={0.7} /></A><A c="s2"><Lock x={300} y={90} k={1.5} open /></A>
      <A c="s3"><Arrow x={178} y={108} w={36} /><Arrow x={82} y={108} w={36} r={180} /></A><Robot x={130} y={108} k={1.4} />
    </>
  ),
  proceed: () => (
    <>
      <Row x={18} y={32} w={134}><Trace v={0} /></Row><Row x={18} y={82} w={134} on><Trace v={1} color={PAPER} /></Row><Row x={18} y={132} w={134}><Trace v={2} /></Row>
      <A c="s1"><Arrow x={160} y={100} w={32} /><Room x={204} w={180} /><Way d="M242 74H300V136H358" /></A>
      <A c="s2"><At x={246} y={74}><circle r="36" fill="none" stroke={SOFT} strokeWidth="4" strokeDasharray="8 6" /></At></A><A c="s3"><Robot x={246} y={74} k={0.95} /></A>
    </>
  ),
  direction: () => (
    <>
      <Room /><Way d="M75 128H327" /><Start x={75} y={128} /><Goal x={327} y={128} />
      <T x={75} y={166} s={21}>始点</T><T x={327} y={166} s={21}>終点</T>
      <A c="h2"><Arrow x={148} y={62} w={105} /></A><A c="s2"><Arrow x={254} y={62} w={105} r={180} /></A><Robot x={201} y={128} />
    </>
  ),
  locate: () => (
    <>
      <Room /><Block x={140} y={22} w={26} h={80} /><Block x={250} y={100} w={26} h={78} />
      <A c="h1"><Question x={80} y={60} /></A><A c="h2"><Question x={205} y={140} /></A><A c="h3"><Question x={330} y={140} /></A><A c="s3"><Robot x={322} y={64} r={180} k={1.25} /></A>
    </>
  ),
  speed3: () => (
    <>
      <path d="M20 67H382M20 133H382" stroke={SOFT} strokeWidth="3" />
      {[['低速', 34, 128], ['中速', 100, 233], ['高速', 166, 353]].map(([name, y, x]) => (
        <g key={name}><T x={36} y={y + 7} s={20}>{name}</T><A c="go" x={90 - x}><Robot x={x} y={y} k={0.95} /></A></g>
      ))}
    </>
  ),
  reselect: () => (
    <>
      <A c="go" y={-100}><rect x="10" y="124" width="166" height="52" rx="9" fill={SEL} /></A>
      <Row x={18} y={32}><Trace v={0} /></Row><Row x={18} y={82}><Trace v={1} /></Row><Row x={18} y={132}><Trace v={2} /></Row>
      <Room x={204} w={180} /><A c="h3"><Way d="M228 140L268 80L313 140L360 70" /></A><A c="s3"><Way d="M228 140Q294 -10 360 140" /></A>
    </>
  ),
  openMap: () => (
    <>
      <Folder small />
      <A c="op" x={-200} y={25} o={[275, 100]}>
        <rect x="168" y="30" width="212" height="140" fill={MAP_FREE} stroke={MAP_OCCUPIED} strokeWidth="6" />
        <Home x={210} y={134} /><Pin x={255} y={82} n={1} r={-90} /><Pin x={325} y={110} n={2} />
      </A>
    </>
  ),
  look: () => (
    <>
      <Room /><Person x={320} y={75} /><A c="s3"><path d="M160 113L286 86" stroke={INK} strokeWidth="4" strokeDasharray="9 7" /></A>
      <At x={115} y={122} r={-12.7}><A c="tn" r={102.7}><Robot k={1.45} /></A></At>
    </>
  ),
  distance: () => (
    <>
      <Room /><Person x={325} y={112} />
      <A c="s1"><path d="M120 122H288M134 111L120 122L134 133M274 111L288 122L274 133" stroke={INK} strokeWidth="4.5" fill="none" /><T x={204} y={88} s={32}>2.4 m</T></A><Robot x={78} y={122} k={1.2} />
    </>
  ),
  radar: () => (
    <>
      <g fill="none" stroke={SOFT} strokeWidth="3"><circle cx="201" cy="162" r="65" /><circle cx="201" cy="162" r="130" /></g>
      <circle cx="120" cy="82" r="18" fill={INK} /><circle cx="285" cy="82" r="18" fill={INK} />
      <A c="s2"><circle cx="285" cy="82" r="18" fill={PAPER} stroke={INK} strokeWidth="5" /><circle cx="285" cy="82" r="29" fill="none" stroke={INK} strokeWidth="4" /></A><Robot x={201} y={162} r={-90} k={1.1} />
    </>
  ),
  range: () => {
    const view = (r, k) => (
      <>
        <g fill="none" stroke={SOFT} strokeWidth="3"><circle cx="201" cy="82" r={r} /><circle cx="201" cy="82" r={2 * r} /></g>
        <circle cx={201 + 1.2 * r} cy={82 - 0.5 * r} r={15 * k} fill={INK} /><Robot x={201} y={82} r={-90} k={k} />
      </>
    )
    const bar = (x) => <><path d="M90 178H312" stroke={SOFT} strokeWidth="8" strokeLinecap="round" /><circle cx={x} cy="178" r="20" fill={INK} /><circle cx={x} cy="178" r="17.5" fill={PAPER} /><circle cx={x} cy="178" r="14" fill={OK} /></>
    return <><A c="h2">{view(56, 0.95)}{bar(130)}</A><A c="s2">{view(30, 0.5)}{bar(272)}</A></>
  },
  swap: () => {
    const map = (x, y, k) => <At x={x} y={y} k={k}><rect width="100" height="72" fill={MAP_FREE} stroke={MAP_OCCUPIED} strokeWidth="5" /><path d="M16 56L44 22L82 48" stroke={MAP_GO} strokeWidth="4.5" fill="none" /></At>
    const radar = (x, y, k) => (
      <At x={x} y={y} k={k}><rect width="100" height="72" fill={PAPER} stroke={INK} strokeWidth="2.5" /><circle cx="50" cy="38" r="15" fill="none" stroke={SOFT} strokeWidth="2.5" /><circle cx="50" cy="38" r="30" fill="none" stroke={SOFT} strokeWidth="2.5" /><Robot x={50} y={38} r={-90} k={0.3} /><circle cx="70" cy="20" r="6" fill={INK} /></At>
    )
    return <><A c="h2">{radar(32, 22, 2.2)}{map(278, 106, 1.05)}</A><A c="s2">{map(32, 22, 2.2)}{radar(278, 106, 1.05)}</A></>
  },
  followRun: () => <><Room /><A c="go" x={-190}><Person x={325} y={105} /></A><A c="go" x={-145}><Robot x={215} y={105} k={1.2} /></A></>,
  teachFollow: () => (
    <>
      <Room /><Start x={70} y={112} /><Way c="dr" d="M80 112H220" /><A c="go" x={-170}><Person x={325} y={105} /></A><A c="go" x={-150}><Robot x={220} y={112} k={1.1} /></A>
    </>
  ),
  teachManual: () => (
    <>
      <Room w={222} /><Start x={56} y={100} /><Way c="dr" d="M66 100H190" /><PushRight x={318} y={100} k={1.15} /><A c="go" x={-125}><Robot x={190} y={100} k={1.1} /></A>
    </>
  ),
  overwrite: () => (
    <>
      <Room /><A c="h3"><path d="M62 130Q190 -10 300 130" fill="none" stroke={SOFT} strokeWidth="6" strokeDasharray="11 8" /></A>
      <Start x={62} y={130} /><Way c="dr" d="M72 130H305" /><A c="go" x={-233}><Robot x={305} y={130} k={1.1} /></A>
    </>
  ),
  gauge: () => (
    <>
      <T x={201} y={106} s={56}>0.3</T><T x={201} y={138} s={22}>m/s</T>
      {[[60, '左'], [304, '右']].map(([x, name]) => (
        <g key={name}>
          <A c="gr" sy={0.05} o={[0, 154]}><rect x={x} y="74" width="38" height="80" fill={SEL} /></A><A c="s3"><rect x={x} y="50" width="38" height="24" fill={MAP_WARN} /></A>
          <rect x={x} y="18" width="38" height="137" fill="none" stroke={INK} strokeWidth="3" /><T x={x + 19} y={184} s={22}>{name}</T>
        </g>
      ))}
    </>
  ),
  surround: () => (
    <>
      {[[60, 30], [95, 22], [135, 28], [48, 160], [90, 175], [140, 172], [50, 95]].map(([x, y]) => <circle key={`${x}-${y}`} cx={x} cy={y} r="5" fill={MAP_SCAN} />)}
      <A c="go" x={95}><Block x={262} y={62} w={36} h={76} /></A><Robot x={165} y={100} k={1.7} />
      <A c="s3"><path d="M208 58V142" stroke={MAP_WARN} strokeWidth="11" /><T x={345} y={110} s={28}>40 cm</T></A>
    </>
  ),
  motor: () => (
    <>
      <Room w={190} /><Climber />
      {[[305, 42, -90], [305, 158, 90], [247, 100, 180], [363, 100, 0]].map(([x, y, r], i) => (
        <At key={r} x={x} y={y}><rect x="-26" y="-26" width="52" height="52" rx="7" fill={i ? PAPER : SEL} stroke={INK} strokeWidth="3" /><path transform={`rotate(${r})`} d="M15 0L-10 -13V13Z" fill={i ? INK : PAPER} /></At>
      ))}
    </>
  ),
}
