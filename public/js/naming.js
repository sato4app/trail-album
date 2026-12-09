// フォルダ名・ファイル名の作成と、Windows で使えない文字の除去
// 日時はすべて日本時間で扱う。端末のタイムゾーン設定に左右されないよう、
// 9時間ずらした時刻を UTC として読み出す(getUTC〜)。
// 名前の最大文字数は constants.js に置く。
import { MAX_NAME_LENGTH } from './constants.js';

export const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

const pad2 = (n) => String(n).padStart(2, '0');
export const pad3 = (n) => String(n).padStart(3, '0');

// 日本時間の年・月・日・時・分・秒
function jstParts(ms) {
  const d = new Date(ms + JST_OFFSET_MS);
  return {
    y: d.getUTCFullYear(),
    mo: pad2(d.getUTCMonth() + 1),
    d: pad2(d.getUTCDate()),
    h: pad2(d.getUTCHours()),
    mi: pad2(d.getUTCMinutes()),
    s: pad2(d.getUTCSeconds())
  };
}

// 20261118(フォルダ名用)
export function formatJstDate(ms) {
  const p = jstParts(ms);
  return `${p.y}${p.mo}${p.d}`;
}

// 名前が日付で始まっているか(20261029-… / 2026-10-29_… など)。
// minoh-hiking の KMZ は出力時のファイル名(既定は yyyymmdd-nn)が Document 名になるため、
// 先頭に日付を持つことが多い。年月日として正しい値のときだけ日付とみなす。
export function startsWithDate(name) {
  const m = /^(\d{4})(?:(\d{2})(\d{2})|([-_.])(\d{2})\4(\d{2}))(?!\d)/.exec(name);
  if (!m) return false;
  const month = Number(m[2] ?? m[5]);
  const day = Number(m[3] ?? m[6]);
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

// 2026/11/18 10:32(画面表示用)
export function formatJstDateTime(ms) {
  const p = jstParts(ms);
  return `${p.y}/${p.mo}/${p.d} ${p.h}:${p.mi}`;
}

// 2026/11/18 10:32:15(地図のマーカーの表示用。KMZ・GPX に記録された日時を、秒まで日本時間で出す)
export function formatJstDateTimeSeconds(ms) {
  return `${formatJstDateTime(ms)}:${jstParts(ms).s}`;
}

// 2026/11/18 10:32〜12:45(画面表示用。日をまたぐときは終わりにも日付を付ける)を、
// 表の列の幅が足りないときに折り返してよい所で2つに分けて返す。つなげると1行の表示になる。
//   同じ日:     ['2026/11/18 ', '10:32〜12:45']
//   日をまたぐ: ['2026/11/18 10:32〜', '2026/11/19 08:10']
export function formatJstRangeParts(startMs, endMs) {
  const s = jstParts(startMs);
  const e = jstParts(endMs);
  if (s.y === e.y && s.mo === e.mo && s.d === e.d) {
    return [`${s.y}/${s.mo}/${s.d} `, `${s.h}:${s.mi}〜${e.h}:${e.mi}`];
  }
  return [`${formatJstDateTime(startMs)}〜`, formatJstDateTime(endMs)];
}

// 20261118-1032(写真のファイル名用)
function formatJstCompact(ms) {
  const p = jstParts(ms);
  return `${p.y}${p.mo}${p.d}-${p.h}${p.mi}`;
}

// ファイル名・フォルダ名に使えるように整える。
// - 改行・タブは空白1つにする
// - Windows で使えない文字 \ / : * ? " < > | と制御文字を除く
// - # と % も除く(Excel の「写真ファイル」のハイパーリンクで、# はファイル内の位置、
//   % は文字コードの記号と解釈され、リンクから写真を開けなくなるため)
// - 前後の空白を除き、maxLength 文字で切ったうえで、末尾のピリオド・空白を除く
//   (Windows は末尾のピリオド・空白を黙って削るため、名前が食い違う)
// eslint-disable-next-line no-control-regex
const INVALID_NAME_CHARS = /[\\/:*?"<>|#%\u0000-\u001f\u007f]/g;

export function sanitizeName(text, maxLength = MAX_NAME_LENGTH) {
  const cleaned = String(text ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(INVALID_NAME_CHARS, '')
    .trim();
  // サロゲートペア(絵文字など)を途中で切らないよう、文字単位で数える
  const cut = Array.from(cleaned).slice(0, maxLength).join('');
  return cut.replace(/[.\s]+$/u, '');
}

// 「名前」の欄に入力された文字を、保存に使う名前にする(sanitizeName と同じ規則)。
// 入力欄の下で知らせるため、除いた文字(使えない文字。重なりは除く)と、長すぎて切ったかも返す。
//   { name, removed: ['/', ':' …], truncated }
export function checkSaveName(text) {
  const spaced = String(text ?? '').replace(/[\r\n\t]+/g, ' ');
  const removed = [...new Set(spaced.match(INVALID_NAME_CHARS) || [])];
  const cleaned = spaced.replace(INVALID_NAME_CHARS, '').trim();
  return {
    name: sanitizeName(text, MAX_NAME_LENGTH),
    removed,
    truncated: Array.from(cleaned).length > MAX_NAME_LENGTH
  };
}

// 画面と Excel に出す名称。空のときは「写真001」のように番号で補う。
// 番号の無い(no が null: 保存しない)写真は「(名称なし)」にする
export function displayNameOf(photo, no) {
  return photo.name || (no === null ? '(名称なし)' : `写真${pad3(no)}`);
}

// 写真のファイル名: 番号3桁_YYYYMMDD-HHmm_名称.拡張子
// 撮影日時が無ければ日時部分を、名称が空なら名称部分を省く。
// 番号の無い(no が null: 保存しない)写真は番号部分を省く(写真の一覧の「写真を保存」で1枚だけ保存するとき)。
// 省いて何も残らなければ「写真」にする。
// 名称部分の空白(全角の空白・改行・タブを含む)は _ に置き換える(箕面 大滝 → 箕面_大滝)。
// 名称に元からある - は、利用者が意図して付けたものとして残す(Minoh - Falls → Minoh_-_Falls)。
// 続く空白や、空白の前後にある _ は1つの _ にまとめる(見分けが付かないため)。
// 写真はもともと名前を付け直して保存するので、空白を含めなければ Excel の「写真ファイル」の
// ハイパーリンクで空白の扱い(%20 への置き換え)を気にしなくてよい。
export function buildPhotoFileName(no, photo) {
  const parts = no === null ? [] : [pad3(no)];
  if (Number.isFinite(photo.timeMs)) parts.push(formatJstCompact(photo.timeMs));
  // 先に sanitizeName で前後の空白を除いてから置き換える(名称の先頭・末尾が _ にならないように)
  const name = sanitizeName(photo.name).replace(/[\s_]*\s[\s_]*/gu, '_');
  if (name) parts.push(name);
  return `${parts.join('_') || '写真'}.${photo.ext}`;
}

// 拡張子を除いたファイル名
export function baseNameOf(fileName) {
  return String(fileName).replace(/\.[^./\\]*$/, '');
}

// 写真の番号(保存の通し番号)・名称・保存するファイル名を付ける(画面の写真の一覧と保存で共通)。
// album は merge.js の buildAlbum の結果で、保存する写真(写真の一覧でチェックを入れた写真)だけをまとめたもの
// (photos は保存の順。app.js の applyPhotoSelection)
export function planPhotos(album) {
  return album.photos.map((photo, i) => {
    const no = i + 1;
    return {
      ...photo,
      no,
      displayName: displayNameOf(photo, no),
      fileName: buildPhotoFileName(no, photo)
    };
  });
}

// ===== 保存の「名前」(出力フォルダ名・Excel・ZIP の名前) =====
// album は merge.js の buildAlbum の結果、track は buildTrack の結果(どちらも読み込んでいなければ null)

// 名前の既定値: yyyymmdd_<名前のもと>
// 名前のもとは、KMZ があれば KML の Document 名(無ければ KMZ のファイル名)、GPX だけなら GPX のファイル名
// (拡張子なし)。KMZ・GPX が複数なら、いちばん早いもの(album.files・track.files の先頭)を使う。
// 名前のもとが日付で始まるとき(20261029-ようらく台園地 など)は、日付が2回入らないよう名前のもとだけにする。
// 前に付ける日付は、最も早い撮影日(GPX だけなら最も早い記録日。日本時間)。日時が無ければ nowMs の日付。
export function defaultSaveName(album, track, nowMs) {
  let title;
  let times;
  if (album) {
    title = sanitizeName(album.title) || sanitizeName(baseNameOf(album.fileName)) || '写真';
    times = album.photos.map((p) => p.timeMs);
  } else {
    title = sanitizeName(baseNameOf(track.files[0].source.fileName)) || '移動経路';
    times = track.files.flatMap((f) => f.segments.map((s) => s.startMs));
  }
  if (startsWithDate(title)) return title;
  const known = times.filter(Number.isFinite);
  const dateMs = known.length > 0 ? Math.min(...known) : nowMs;
  return sanitizeName(`${formatJstDate(dateMs)}_${title}`);
}

// 名前の候補: 既定値、KML の Document 名、KMZ・GPX のファイル名(拡張子なし)。使えない文字を除き、重なりは1つにする
export function saveNameCandidates(album, track, nowMs) {
  const names = [defaultSaveName(album, track, nowMs)];
  if (album) names.push(...album.titles, ...album.files.map((f) => baseNameOf(f.fileName)));
  if (track) names.push(...track.files.map((f) => baseNameOf(f.source.fileName)));
  return [...new Set(names.map((n) => sanitizeName(n)).filter(Boolean))];
}

// 保存の計画: 出力フォルダ(名前 name)の中に置くものの名前を決める。
//   { folderName, xlsxFileName, photos, kmz: { fileName, count, original } | null, gpx: { fileName, count, original } | null }
// - album は保存する写真だけをまとめたもの(planPhotos と同じ。保存する写真が無ければ null)
// - track は保存する経路(経路ごとの内訳でチェックを入れた経路)だけをまとめたもの(merge.js の buildTrack の結果。
//   保存する経路が無ければ null)。写真の撮影場所で分けた経路の一部を外したときは、残った部分がそれぞれ1本の経路になり、
//   partial が true になる(app.js の applyRouteSelection)
// - includeKmz が true なら、KMZ から作るもの全部(Excel(<名前>.xlsx)・写真(photos フォルダ)・KMZ(<名前>.kmz))を
//   保存する。false か保存する写真が無ければ、どれも無し(xlsxFileName・kmz は null、photos は [])
// - includeGpx が true なら、GPX(<名前>.gpx)を保存する。false か保存する経路が無ければ、gpx は null
// - count は、保存する写真・経路が入っている KMZ・GPX の数
// - original が true なら、元のファイルのまま保存する。そうでなければ、保存する写真・経路だけで1つのファイルを作る
//   (merge-writer.js)。元のファイルのまま保存するのは、保存する写真・経路が1つのファイルのもので、
//   そのファイルの写真・経路をすべて保存するときだけ。KMZ は album.files の whole(元の KMZ の写真をすべて持つか:
//   app.js の applyPhotoSelection)で、GPX は一部だけの経路(partial)が無く、経路の数が元の GPX(source)の
//   経路の数と同じかで確かめる
export function buildSavePlan({ album, track, name, includeKmz, includeGpx }) {
  const useKmz = !!album && includeKmz;
  const useGpx = !!track && includeGpx;
  return {
    folderName: name,
    xlsxFileName: useKmz ? `${name}.xlsx` : null,
    photos: useKmz ? planPhotos(album) : [],
    kmz: useKmz
      ? { fileName: `${name}.kmz`, count: album.files.length, original: album.files.length === 1 && album.files[0].whole }
      : null,
    gpx: useGpx
      ? {
        fileName: `${name}.gpx`,
        count: track.files.length,
        original: track.files.length === 1 && !track.files[0].segments.some((s) => s.partial) &&
          track.files[0].segments.length === track.files[0].source.segments.length
      }
      : null
  };
}
