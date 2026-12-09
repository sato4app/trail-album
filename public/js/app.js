// Trail Album のエントリポイント(画面の制御)
// KMZ・GPX を読み込んでプレビューを表示し、写真の一覧の Excel と元の画質の写真(KMZ があるとき)、
// 読み込んだ KMZ・GPX ファイル(選んだとき)を、利用者が付けた名前のフォルダにまとめて、
// フォルダへ直接保存するか、ZIP でダウンロードする。処理はすべてブラウザの中で行う。
// KMZ・GPX はいくつでも読み込め、後から読み込んだものは今の内容に追加する(merge.js)。
// 写真は KMZ ごと・写真ごとの、経路は GPX ごと・経路ごとのチェックで、保存するものを選べる
// (applyPhotoSelection・applyRouteSelection)。
// 保存される内容(フォルダ・ファイルの木)は、名前やチェックを変えるたびに画面の中で作り直す。
import { readKmz, KmzError } from './kmz-reader.js';
import { readGpx, GpxError, summarize } from './gpx-reader.js';
import { excludeLoadedPhotos, buildAlbum, addSegments, buildTrack } from './merge.js';
import { createThumbnail } from './thumbnail.js';
import { canCopyImage, copyImage, saveImage, flashButton } from './photo-actions.js';
import { canShowMap, updateMap, renderLegend, openPhotoPopup, trackColor } from './map-view.js';
import {
  MAP_WINDOW_PAGE,
  MAP_WINDOW_NAME,
  connectMapWindow,
  openMapWindow,
  sendToMapWindow,
  selectInMapWindow
} from './map-window.js';
import { setupColSplitter } from './col-splitter.js';
import {
  planPhotos,
  displayNameOf,
  buildPhotoFileName,
  defaultSaveName,
  saveNameCandidates,
  checkSaveName,
  buildSavePlan,
  formatJstDateTime,
  formatJstDateTimeSeconds,
  formatJstRangeParts
} from './naming.js';
import { buildWorkbookBlob } from './excel-writer.js';
import { buildMergedKmz, buildMergedGpx } from './merge-writer.js';
import { PHOTO_COLOR, UNSAVED_COLOR, PHOTOS_DIR, MAX_NAME_LENGTH, THUMB_LONG_SIDE } from './constants.js';
import {
  canSaveToFolder,
  loadSaveDir,
  currentSaveDir,
  pickSaveDir,
  clearSaveDir,
  prepareSaveDir,
  saveToFolder,
  buildZipBlob,
  downloadBlob
} from './saver.js';

const $ = (id) => document.getElementById(id);

const state = {
  // 読み込んだ KMZ(readKmz の結果。読み込んだ順。写真は読み込み済みのものと重ならない分だけ)。
  // チェックの状態として、KMZ に checked(KMZ のチェック)、写真に checked(写真のチェック)を持つ(どちらも最初は true)。
  // KMZ の whole は、元の KMZ の写真をすべて持つか(重なりを除いた写真が無いか)
  kmzFiles: [],
  album: null,     // kmzFiles をまとめたもの(merge.js の buildAlbum の結果)。KMZ が無ければ null
  saveAlbum: null, // 保存する写真(チェックを入れた KMZ の、チェックを入れた写真)をまとめたもの。無ければ null(applyPhotoSelection)
  // 読み込んだ GPX の経路(merge.js の addSegments で重なりを除いたもの。読み込んだ順)。
  // 経路の GPX(source: readGpx の結果)は、チェックの状態 checked(GPX のチェック。最初は true)を持つ。
  // 経路は、写真の撮影場所で分けた部分 parts(分ける写真が無ければ1つ)を持つ。
  // 経路のチェックは parts のチェックから決まり、parts のチェックは記録地点の間ごとのチェック spanChecked から決まる(splitRoute)
  segments: [],
  track: null,     // segments をまとめたもの(merge.js の buildTrack の結果)。GPX が無ければ null
  // 保存する経路(チェックを入れた GPX の、チェックを入れた部分)をまとめたもの。無ければ null(applyRouteSelection)
  saveTrack: null,
  // 写真の一覧の行(album のすべての写真。保存の順。地図にも使う)。
  //   { key, photo, file, tr, el, no, displayName, fileName }
  //   key は行の見分け(写真を選ぶときに使う)、photo は写真(kmzFiles の写真)、file はその写真の KMZ、
  //   tr・el は行の要素。no(保存の通し番号。保存しない写真は null)・displayName・fileName は、
  //   チェックを変えるたびに付け直す(applyPhotoSelection)
  photoRows: [],
  // 経路ごとの内訳の行(GPX のファイル名の行・経路の行。表の順)。{ source, segment, label, tr, check, expand }
  //   source はその行の GPX、segment は経路(ファイル名の行は null)、label は経路の番号(1-1 など)、
  //   check はチェック、expand は「展開」のボタン(経路の行だけ)
  routeRows: [],
  // 「展開」で、内訳の右の枠に分けた経路を出している経路(1本だけ。出していなければ null)と、その枠の行
  //   partRows: [{ part, tr, check }](part は経路の parts の1つ)
  expandedRoute: null,
  partRows: [],
  urls: [],        // プレビューで作った画像の URL(写真の一覧を作り直すときに解放する)
  busy: false,     // 読み込み中・保存中
  save: {
    defaultName: '',  // 名前の既定値(読み込んだ内容から作る: naming.js の defaultSaveName)
    edited: false,    // 利用者が名前を既定値から変えたか(変えたら、KMZ・GPX を追加しても名前を書き換えない)
    includeKmz: true, // KMZ から作るもの(Excel・写真・KMZ)を保存するか(読み込んでいない間も、選んだ状態を覚えておく)
    includeGpx: true  // GPX を保存するか
  }
};

init();

function init() {
  // CDN のライブラリが読み込めていなければ、操作できないことを伝える
  if (!globalThis.JSZip || !globalThis.ExcelJS) {
    showStatus([{
      message: '必要なライブラリを読み込めませんでした。インターネットに接続していることを確かめてから、ページを再読み込みしてください。',
      kind: 'error'
    }]);
    $('btnPickFile').disabled = true;
    return;
  }

  $('btnSaveFolder').hidden = !canSaveToFolder;
  $('guideFolder').hidden = !canSaveToFolder;
  $('saveDirRow').hidden = !canSaveToFolder;
  if (!canSaveToFolder) $('saveHint').hidden = false;
  loadSaveDir().then(updateSaveDirLabel);

  $('btnPickFile').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = ''; // 同じファイルを続けて選んでも change が起きるように
    loadFiles(files);
  });
  setupDragAndDrop();
  setupColSplitter($('previewCols'), $('colSplitter'), $('kmzCol'));
  connectMapWindow({ onSelect: (key) => selectPhoto(key, 'window') }); // 別ウインドウの地図でマーカーを押した
  $('btnClearAll').addEventListener('click', onClearAll);
  $('btnClearKmz').addEventListener('click', onClearKmz);
  $('btnClearGpx').addEventListener('click', onClearGpx);
  $('btnClosePart').addEventListener('click', onClosePartPanel);

  $('btnSaveFolder').addEventListener('click', onSaveFolder);
  $('btnPickSaveDir').addEventListener('click', onPickSaveDir);
  $('btnClearSaveDir').addEventListener('click', onClearSaveDir);
  $('btnSaveZip').addEventListener('click', onSaveZip);
  setupSaveForm();

  const dialog = $('photoDialog');
  // 画像の外側(背景)を押したら閉じる
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    $('dialogImage').removeAttribute('src');
  });

  // 保存の途中でページを閉じようとしたら確認する
  window.addEventListener('beforeunload', (e) => {
    if (state.busy) e.preventDefault();
  });
}

// ===== ドラッグ＆ドロップ =====
// ページのどこに落としても受け付ける(受け付け領域から外れて落とすと、
// ブラウザが KMZ をダウンロードしたり、GPX をページの代わりに開いたりしてしまうため)。
function setupDragAndDrop() {
  const zone = $('dropZone');
  let depth = 0;
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');

  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    depth++;
    if (!state.busy) zone.classList.add('is-over');
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) zone.classList.remove('is-over');
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = state.busy ? 'none' : 'copy';
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    zone.classList.remove('is-over');
    if (state.busy) return;
    loadFiles(Array.from(e.dataTransfer.files));
  });
}

// ===== KMZ・GPX の読み込み =====
// 選んだ(置いた)ファイルを、KMZ・GPX ともすべて読み込み、今の内容に追加する。
// 同じ写真・経路は重ねて追加しない(merge.js)。読み込めなかったファイルがあっても、他のファイルは読み込む。
async function loadFiles(files) {
  if (files.length === 0 || state.busy) return;
  setBusy(true);
  const results = []; // 読み込みの結果(1ファイル1行)
  const progress = (message) => showStatus([...results, { message }]);
  const kmzCountBefore = state.kmzFiles.length;
  const segmentsBefore = state.segments;
  try {
    const { kmz, gpx, unknown } = await groupFiles(files);
    for (const file of kmz) results.push(await loadKmz(file, progress));
    for (const file of gpx) results.push(await loadGpx(file, progress));
    if (unknown.length > 0) {
      const names = unknown.map((f) => `「${f.name}」`).join('');
      results.push({ message: `${names}は KMZ, GPX ファイルではないため、読み込みませんでした。`, kind: 'error' });
    }
  } catch (err) {
    console.error(err);
    results.push({ message: `読み込みに失敗しました(${err.message || err})。`, kind: 'error' });
  } finally {
    // 表示は、追加があった側だけ最後に1回作り直す
    if (state.kmzFiles.length !== kmzCountBefore) showKmzPreview();
    if (state.segments !== segmentsBefore) showGpxPreview();
    showStatus(results);
    setBusy(false);
  }
}

// ファイルを KMZ・GPX・それ以外に分ける(並びは選んだ順のまま)
async function groupFiles(files) {
  const groups = { kmz: [], gpx: [], unknown: [] };
  for (const file of files) groups[(await fileKind(file)) || 'unknown'].push(file);
  return groups;
}

// ファイルの種類('kmz' | 'gpx' | null)。拡張子で決め、拡張子で分からないとき
// (拡張子が無い・.xml になっているなど)は中身の先頭で見分ける
async function fileKind(file) {
  if (/\.kmz$/i.test(file.name)) return 'kmz';
  if (/\.gpx$/i.test(file.name)) return 'gpx';
  let head;
  try {
    head = new TextDecoder().decode(await file.slice(0, 1024).arrayBuffer());
  } catch {
    return null;
  }
  if (/<gpx[\s>]/.test(head)) return 'gpx';
  // ZIP の印(PK)で始まり、最初に入っているファイルが KML なら KMZ
  // (Excel の .xlsx なども ZIP なので、ZIP というだけでは KMZ とみなさない)
  if (head.startsWith('PK') && /\.kml/i.test(head)) return 'kmz';
  return null;
}

// KMZ を読み込み、読み込み済みの写真と重ならない写真を追加する(表示は loadFiles が最後に作り直す)。
// 結果の1行({ message, kind })を返す。読み込めなかったときは、今の内容をそのまま残す
async function loadKmz(file, progress) {
  progress(`「${file.name}」を読み込み中…`);
  try {
    const kmz = await readKmz(file);
    const photos = excludeLoadedPhotos(state.kmzFiles, kmz.photos);
    const dupCount = kmz.photos.length - photos.length;
    if (photos.length === 0) {
      return { message: `「${file.name}」の写真 ${dupCount} 枚は、すべて読み込み済みです(追加した写真はありません)。`, kind: 'guide' };
    }
    for (let i = 0; i < photos.length; i++) {
      progress(`「${file.name}」のサムネイルを作成中… ${i + 1} / ${photos.length}`);
      const photo = photos[i];
      photo.blob = new Blob([photo.bytes], { type: photo.type });
      photo.thumb = await createThumbnail(photo.blob);
      photo.checked = true;
    }
    state.kmzFiles.push({ ...kmz, photos, checked: true, whole: photos.length === kmz.photos.length });
    const note = dupCount > 0 ? `(読み込み済みの写真と同じ ${dupCount} 枚は除きました)` : '';
    return { message: `「${file.name}」を読み込み、写真を ${photos.length} 枚追加しました。${note}`, kind: 'ok' };
  } catch (err) {
    console.error(err);
    const message = err instanceof KmzError ? err.message : `読み込みに失敗しました(${err.message || err})。`;
    return { message: `「${file.name}」: ${message}`, kind: 'error' };
  }
}

// GPX を読み込み、経路を追加する(表示は loadFiles が最後に作り直す)。
// 読み込み済みの経路と同じ経路は、記録地点の多いほうを残す(merge.js の addSegments)。
// 結果の1行({ message, kind })を返す。読み込めなかったときは、今の内容をそのまま残す
async function loadGpx(file, progress) {
  progress(`「${file.name}」を読み込み中…`);
  try {
    const gpx = await readGpx(file);
    gpx.checked = true; // GPX のチェック(最初は入れる)
    const { segments, added, replaced, skipped } = addSegments(state.segments, gpx);
    if (added.length + replaced.length === 0) {
      return { message: `「${file.name}」の経路 ${skipped.length} 本は、すべて読み込み済みです(追加した経路はありません)。`, kind: 'guide' };
    }
    state.segments = segments; // 経路のチェック(parts)は、内訳を作るときに付ける(最初はすべて入れる: splitRoute)
    const parts = [];
    if (added.length > 0) parts.push(`経路を ${added.length} 本(記録地点 ${countPoints(added)} 点)追加しました。`);
    if (replaced.length > 0) {
      parts.push(`読み込み済みの経路 ${replaced.length} 本を、記録地点が多いこのファイルの経路に置き換えました。`);
    }
    const note = skipped.length > 0 ? `(読み込み済みの経路と同じ ${skipped.length} 本は除きました)` : '';
    return { message: `「${file.name}」を読み込み、${parts.join('')}${note}`, kind: 'ok' };
  } catch (err) {
    console.error(err);
    const message = err instanceof GpxError ? err.message : `読み込みに失敗しました(${err.message || err})。`;
    return { message: `「${file.name}」: ${message}`, kind: 'error' };
  }
}

// 経路の記録地点の合計(1,234 のように桁区切りで)
function countPoints(segments) {
  return segments.reduce((sum, s) => sum + s.points.length, 0).toLocaleString('ja-JP');
}

// 記録地点数。経路が2本以上なら経路数も付ける(1,234 点(3 経路))
function formatPoints(segments) {
  const routes = segments.length > 1 ? `(${segments.length} 経路)` : '';
  return `${countPoints(segments)} 点${routes}`;
}

// 読み込んだ KMZ・GPX をすべて画面から外し、ページを開いたときの状態に戻す(ファイルは消えない)。
// 再読み込み(F5)と同じく、保存の設定(名前・保存するもの)も最初に戻す。保存先は、再読み込みしても残るものなので残す。
// 地図を別ウインドウで開いていれば、そちらには「表示する地点がありません」と出る
function onClearAll() {
  if (state.busy || (!state.album && !state.track)) return;
  state.kmzFiles = [];
  state.segments = [];
  state.track = null; // 先に KMZ 側を作り直すとき、地図に GPX の経路を描き直さないように
  showKmzPreview();
  showGpxPreview();
  state.save.includeKmz = true;
  state.save.includeGpx = true;
  showStatus([{ message: '読み込んだ KMZ・GPX をすべてクリアしました。', kind: 'ok' }]);
  $('btnPickFile').focus(); // 押したボタンが消えるので、次に押すボタンへ移す(キーボードで操作している人のため)
}

// 読み込んだ KMZ を画面から外す(ファイルは消えない)
function onClearKmz() {
  if (state.busy || state.kmzFiles.length === 0) return;
  state.kmzFiles = [];
  showKmzPreview({ fit: false }); // 地図の中心・縮尺は変えない
  showStatus([{ message: '読み込んだ KMZ をクリアしました。', kind: 'ok' }]);
}

// 読み込んだ GPX を画面から外す(ファイルは消えない)
function onClearGpx() {
  if (state.busy || state.segments.length === 0) return;
  state.segments = [];
  showGpxPreview({ fit: false }); // 地図の中心・縮尺は変えない
  showStatus([{ message: '読み込んだ GPX をクリアしました。', kind: 'ok' }]);
}

// 左側(KMZ)の表示を、読み込んだ KMZ(state.kmzFiles)から作り直す。fit は showMap と同じ
function showKmzPreview({ fit = true } = {}) {
  for (const url of state.urls) URL.revokeObjectURL(url);
  state.urls = [];
  const album = buildAlbum(state.kmzFiles);
  state.album = album;

  $('kmzEmpty').hidden = !!album;
  $('kmzPreview').hidden = !album;
  $('btnClearKmz').hidden = !album;
  updatePreviewSection();

  if (album) {
    // KMZ ごとの写真の枚数(読み込み済みの写真と同じものを除いた、一覧に出している枚数)。
    // 番号の左に、KMZ のチェック(外すと、その KMZ の写真を一覧に出さず、保存もしない: fileCheck)
    $('sumFile').replaceChildren(...album.files.map((f, i) => fileLine(fileNo(i), f.fileName, PHOTO_COLOR,
      [`${f.photos.length} 枚`],
      fileCheck({
        file: f,
        checkAll: () => { for (const photo of f.photos) photo.checked = true; },
        label: `KMZ ${fileNo(i)}`,
        what: '写真',
        onChange: onPhotoSelectionChange
      })
    )));
    $('sumCount').textContent = `${album.photos.length} 枚`;
    $('sumCountItem').hidden = album.files.length < 2; // 1つならファイルの行と同じ数なので出さない
  }
  // 写真は保存の順(すべての KMZ を通した撮影日時の順)に並べる。チェックは、KMZ を追加しても今の状態を残す。
  // No. は、保存する写真に付ける保存の通し番号(保存するファイル名・Excel と同じ番号: applyPhotoSelection)
  const fileOf = new Map(state.kmzFiles.flatMap((f) => f.photos.map((p) => [p, f])));
  state.photoRows = (album?.photos ?? []).map((photo, key) => ({ key, photo, file: fileOf.get(photo) }));
  $('photoRows').replaceChildren(...state.photoRows.map(photoRow));
  applyPhotoSelection();
  renderRouteTable(); // 経路を分ける写真が変わる
  showMap({ fit });
  refreshSaveSection();
}

// 右側(GPX)の表示を、読み込んだ経路(state.segments)から作り直す。fit は showMap と同じ
function showGpxPreview({ fit = true } = {}) {
  const track = buildTrack(state.segments);
  state.track = track;

  $('gpxEmpty').hidden = !!track;
  $('gpxPreview').hidden = !track;
  $('btnClearGpx').hidden = !track;
  updatePreviewSection();

  if (track) {
    // GPX ごとの記録地点数(経路数)・移動距離(読み込み済みの経路と同じものを除いた、内訳に出している経路の分)。
    // 番号の左に、GPX のチェック(外すと、その GPX の経路を内訳に出さず、保存もしない: fileCheck)
    $('gpxFile').replaceChildren(...track.files.map((f, i) => fileLine(fileNo(i), f.source.fileName, trackColor(i), [
      formatPoints(f.segments),
      formatDistance(f.segments.reduce((sum, s) => sum + s.distanceM, 0))
    ], fileCheck({
      file: f.source,
      checkAll: () => { for (const segment of f.segments) setRouteChecked(segment, true); },
      label: `GPX ${fileNo(i)}`,
      what: '経路',
      onChange: onRouteSelectionChange
    }))));
    $('gpxPoints').textContent = formatPoints(track.files.flatMap((f) => f.segments));
    $('gpxDistance').textContent = formatDistance(track.distanceM);
    const single = track.files.length < 2; // 1つならファイルの行と同じ数なので、合計は出さない
    $('gpxPointsItem').hidden = single;
    $('gpxDistanceItem').hidden = single;
  }
  renderRouteTable();
  showMap({ fit });
  refreshSaveSection();
}

// 経路ごとの内訳を、読み込んだ経路(state.track)と、写真の一覧に出している写真から作り直す。
// GPX ごとに、ファイル名の行と、その経路(1-1, 1-2 …)の行を並べ、経路の No. の左にチェックを置く。
// 経路は写真の撮影場所で分け(splitRoute)、経路の行の右の「展開」で、分けた経路(1-1-1, 1-1-2 …)を
// 内訳の右の別の枠に出す(renderPartPanel)。写真が変わったとき(KMZ の読み込み・クリア、KMZ・写真のチェック)にも呼ぶ
// (写真のチェックでは区切りは変わらないが、区切りの写真の No. と名称が変わる)。
// チェックと、どの経路を展開しているかは、作り直しても今の状態を残す
function renderRouteTable() {
  // 区切りに使う写真: 写真の一覧に出している写真(チェックを入れた KMZ の写真。写真のチェックは問わない)のうち、撮影日時のあるもの
  const photos = state.photoRows.filter((row) => row.file.checked && Number.isFinite(row.photo.timeMs));
  state.routeRows = (state.track?.files ?? []).flatMap((f, i) => [
    { source: f.source, segment: null, label: null, tr: segmentGroupRow(fileNo(i), f.source.fileName, trackColor(i)) },
    ...f.segments.map((segment, j) => {
      splitRoute(segment, photos);
      const label = segmentNo(i, j);
      return { source: f.source, segment, label, ...segmentRow(segment, label) };
    })
  ]);
  $('segRows').replaceChildren(...state.routeRows.map((row) => row.tr));
  renderPartPanel();
  applyRouteSelection();
}

// KMZ・GPX のどちらかを読み込んでいるときだけ「内容を確かめる」と、上の「すべてクリア」を出す
function updatePreviewSection() {
  const hasData = !!state.album || !!state.track;
  $('previewSection').hidden = !hasData;
  $('btnClearAll').hidden = !hasData;
}

// KMZ・GPX の番号(それぞれ 1, 2, 3 …)。経路の番号は、GPX の番号と GPX の中での順番(1-1, 1-2, 2-1 …)
const fileNo = (index) => String(index + 1);
const segmentNo = (fileIndex, segmentIndex) => `${fileIndex + 1}-${segmentIndex + 1}`;

// ファイル名の行: 左に番号(色は地図のマーカーの色)とファイル名、
// 右にファイルごとの数(stats: 写真の枚数、記録地点数・移動距離)。数は行どうしで列をそろえる(style.css の .file-list)。
// check(チェックボックス: fileCheck)を渡すと番号の左に置き、ファイル名を押してもチェックを切り替えられるようにする。
// チェックを外しているファイルの行は薄く出す(is-off)
function fileLine(no, name, color, stats, check = null) {
  const div = document.createElement('div');
  div.className = 'file-line';
  if (check) div.classList.toggle('is-off', !check.checked);
  const nameEl = document.createElement(check ? 'label' : 'span');
  nameEl.className = 'file-name';
  if (check) nameEl.append(check);
  nameEl.append(fileBadge(no, color), name);
  div.append(nameEl, ...stats.map((text) => {
    const span = document.createElement('span');
    span.className = 'file-stat';
    span.textContent = text;
    return span;
  }));
  return div;
}

function fileBadge(no, color) {
  const badge = document.createElement('span');
  badge.className = 'file-badge';
  badge.style.backgroundColor = color;
  badge.textContent = no;
  return badge;
}

// 8.4 km(minoh-hiking の統計表と同じく小数点以下1位)
function formatDistance(meters) {
  return `${(meters / 1000).toFixed(1)} km`;
}

// 経路ごとの内訳の、GPX のファイル名の行
function segmentGroupRow(no, name, color) {
  const tr = document.createElement('tr');
  tr.className = 'group-row';
  const th = document.createElement('th');
  th.colSpan = 5;
  // ファイル名が長くても表を広げない(style.css の .group-name)
  const nameEl = document.createElement('div');
  nameEl.className = 'group-name';
  nameEl.append(fileBadge(no, color), name);
  th.append(nameEl);
  tr.append(th);
  return tr;
}

// 経路ごとの内訳の、経路の行(No. は 1-1 など)。No. の左に経路のチェックを置き、右端に「展開」のボタンを置く。
// 経路のチェックは、分けた経路のチェックをまとめて表す(すべて入れた・一部だけ(−)・すべて外した: applyRouteSelection)。
// 押すと、分けた経路のチェックをすべて入れる(すべて入れていたときは、すべて外す)。
// 「展開」は、分けた経路を内訳の右の枠に出す(出せるのは1本ずつ。別の経路の「展開」を押すと、枠の中身をその経路に替える。
// 出している経路では「閉じる」になる)。写真で分けられない経路では押せない。{ tr, check, expand } を返す
function segmentRow(segment, label) {
  const check = segCheck(`移動経路 ${label}`, 'チェックを入れた経路だけを、「保存する」で保存します', () => {
    setRouteChecked(segment, check.checked);
    onRouteSelectionChange();
  });

  const expand = document.createElement('button');
  expand.type = 'button';
  expand.className = 'btn btn-mini seg-expand';
  const count = segment.parts.length;
  expand.disabled = count < 2;
  expand.title = count < 2
    ? 'この経路の記録の間に撮った写真が無いため、写真の撮影場所で分けられません'
    : `写真の撮影場所で分けた経路(${count} 本)を、右の枠に表示します`;
  expand.setAttribute('aria-controls', 'partPanel');
  expand.addEventListener('click', () => {
    state.expandedRoute = state.expandedRoute === segment ? null : segment;
    renderPartPanel();
    applyRouteSelection();
  });
  const expandCell = cell('', 'col-expand');
  expandCell.append(expand);

  const tr = document.createElement('tr');
  tr.append(
    noCell(check, label),
    timeCell(segment),
    cell(`${segment.points.length.toLocaleString('ja-JP')} 点`, 'col-num'),
    cell(formatDistance(segment.distanceM), 'col-num'),
    expandCell
  );
  return { tr, check, expand };
}

// 分けた経路の枠の、分けた経路の行(No. は 1-1-1 など)。No. の左にチェック(外すと、その部分を保存しない)を置き、
// 区間の列に、区切りの写真(どの写真からどの写真までか)と、その下に記録の日時・地点数・移動距離を出す
// (枠を内訳の表の右に並べられるよう、列を2つにして幅を詰める)。{ tr, check } を返す
function partRow(segment, part, label) {
  const check = segCheck(`移動経路 ${label}`, 'チェックを外すと、この部分を保存しません', () => {
    setPartChecked(segment, part, check.checked);
    onRouteSelectionChange();
  });
  const between = document.createElement('div');
  between.className = 'part-photos';
  between.textContent = `${photosLabel(part.startPhotos) || '始め'} → ${photosLabel(part.endPhotos) || '終わり'}`;
  const range = cell('', 'col-range');
  range.append(between, partMeta(part.summary));

  const tr = document.createElement('tr');
  tr.append(noCell(check, label), range);
  return { tr, check };
}

// 分けた経路の、記録の日時・地点数・移動距離(「2026/11/01 10:00〜10:05 ・ 2 点 ・ 0.1 km」)。
// 枠が狭いときは、日付と時刻の間と「・」の前後だけで折り返す(span の中は style.css で折り返さない)
function partMeta(summary) {
  const span = (text) => {
    const el = document.createElement('span');
    el.textContent = text;
    return el;
  };
  const div = document.createElement('div');
  div.className = 'part-meta';
  if (summary.startMs === null) {
    div.append(span('(記録時刻なし)'));
  } else {
    const [first, second] = formatJstRangeParts(summary.startMs, summary.endMs);
    div.append(span(first), document.createElement('wbr'), span(second));
  }
  div.append(' ・ ', span(`${summary.points.length.toLocaleString('ja-JP')} 点`), ' ・ ', span(formatDistance(summary.distanceM)));
  return div;
}

// 内訳の右の、分けた経路の枠を、展開している経路(state.expandedRoute)から作り直す。
// 展開している経路が内訳から無くなった(GPX をクリアした・置き換えた)ときは閉じる。
// 区切る写真が無くなって分けられなくなったときは、枠の行を空にするが、展開している経路は覚えておく
// (KMZ のチェックを入れ直すなどで、また分けられるようになれば、枠を出し直す)。
// 枠を出すか(GPX のチェックを外していないか)は applyRouteSelection で決める
function renderPartPanel() {
  const row = state.routeRows.find((r) => r.segment && r.segment === state.expandedRoute);
  if (!row) state.expandedRoute = null;
  const parts = row && row.segment.parts.length > 1 ? row.segment.parts : [];
  state.partRows = parts.map((part, k) => ({ part, ...partRow(row.segment, part, `${row.label}-${k + 1}`) }));
  $('partRows').replaceChildren(...state.partRows.map((r) => r.tr));
  if (parts.length > 0) {
    $('partPanelTitle').textContent = `経路 ${row.label} を写真で分割`;
    $('partPanelInfo').textContent = `${row.source.fileName} の経路 ${row.label} を、写真の撮影場所で ${parts.length} 本に分けています。`;
  }
}

// 分けた経路の枠の「閉じる」
function onClosePartPanel() {
  const row = state.routeRows.find((r) => r.segment && r.segment === state.expandedRoute);
  state.expandedRoute = null;
  renderPartPanel();
  applyRouteSelection();
  row?.expand.focus(); // 押したボタンが枠ごと消えるので、その経路の「展開」へ移す(キーボードで操作している人のため)
}

// 経路ごとの内訳のチェック(経路・分けた経路)。name は読み上げ用の名前(「移動経路 1-1」など)
function segCheck(name, title, onChange) {
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.className = 'seg-check';
  check.disabled = state.busy;
  check.title = title;
  check.setAttribute('aria-label', `保存する: ${name}`);
  check.addEventListener('change', onChange);
  return check;
}

// 経路ごとの内訳の No. のセル: チェックと No.(No. の文字を押しても切り替えられる)
function noCell(check, label) {
  const noText = document.createElement('span');
  noText.textContent = label;
  const noLabel = document.createElement('label');
  noLabel.className = 'seg-no';
  noLabel.append(check, noText);
  const td = cell('', 'col-no');
  td.append(noLabel);
  return td;
}

// 区切りの写真の呼び名(「No.3 森」。同じ地点で区切った写真が2枚以上なら「No.3 森 ほか1枚」)。写真が無ければ ''
function photosLabel(rows) {
  if (rows.length === 0) return '';
  return photoLabel(rows[0]) + (rows.length > 1 ? ` ほか${rows.length - 1}枚` : '');
}

// 経路ごとの内訳の、記録の日時のセル。列の幅が足りないときは、
// 日付と時刻の間(日をまたぐときは「〜」の後)だけで折り返す(span の中は style.css で折り返さない)
function timeCell(segment) {
  if (segment.startMs === null) {
    const td = cell('(記録時刻なし)', 'col-time');
    td.classList.add('is-empty');
    return td;
  }
  const td = cell('', 'col-time');
  const [first, second] = formatJstRangeParts(segment.startMs, segment.endMs).map((text) => {
    const span = document.createElement('span');
    span.textContent = text;
    return span;
  });
  td.append(first, document.createElement('wbr'), second);
  return td;
}

// ===== 経路を写真の撮影場所で分ける =====

// 経路(segment)を、写真(photos: 写真の一覧の行。撮影日時のあるもの)の撮影場所で分け、segment.parts を作り直す。
// 区切りは、経路の記録の間(最初〜最後の記録時刻)に撮った写真ごとに、撮影日時に最も近い時刻の記録地点
// (撮影日時で決めるので、同じ道を往復・周回する経路でも、行き・帰りを取り違えない)。
// 同じ地点になった写真は1つの区切りにまとめ、経路の最初・最後の地点になった写真では区切らない。
// 区切りの地点は、前後の両方の部分に入れる(地図の線が途切れないように)。
//   parts: [{ from, to, checked, startPhotos, endPhotos, summary }]
//   from・to は記録地点の番号(両端を含む)、startPhotos・endPhotos は始め・終わりの区切りの写真(写真の一覧の行。
//   経路の最初・最後なら [])、summary はその部分の記録地点・移動距離・記録の日時(gpx-reader.js の summarize)
// チェックは、記録地点の間(地点 i〜i+1)ごとに覚えておき(segment.spanChecked。初めはすべて入れる)、
// 部分のチェックは、その部分の間に1つでもチェックがあれば入れる(setPartChecked で、部分の間をまとめて入れる・外す)。
// 区切りが減って部分がまとまっても、外していた間を覚えているので、区切りが戻れば(KMZ のチェックを入れ直すなど)元のチェックに戻る
function splitRoute(segment, photos) {
  const last = segment.points.length - 1;
  const cuts = new Map(); // 区切りの地点の番号 → その地点で区切る写真
  if (segment.startMs !== null) {
    for (const row of photos) {
      const ms = row.photo.timeMs;
      if (ms < segment.startMs || ms > segment.endMs) continue;
      const index = nearestPointIndex(segment.points, ms);
      if (index <= 0 || index >= last) continue;
      if (!cuts.has(index)) cuts.set(index, []);
      cuts.get(index).push(row);
    }
  }
  const bounds = [0, ...[...cuts.keys()].sort((a, b) => a - b), last];
  // 記録地点が1つだけの経路も、間が1つあるものとして扱う
  segment.spanChecked ??= new Array(Math.max(1, last)).fill(true);
  segment.parts = bounds.slice(1).map((to, k) => {
    const from = bounds[k];
    const part = {
      from,
      to,
      checked: false,
      startPhotos: cuts.get(from) ?? [],
      endPhotos: cuts.get(to) ?? [],
      summary: summarize(segment.points.slice(from, to + 1))
    };
    const [start, end] = partSpans(part);
    part.checked = segment.spanChecked.slice(start, end).some(Boolean);
    return part;
  });
}

// 部分の、記録地点の間の範囲 [start, end)(segment.spanChecked の番号。記録地点が1つの部分は、その地点の後ろの間)
function partSpans(part) {
  return [part.from, Math.max(part.from + 1, part.to)];
}

// 部分(経路の parts の1つ)のチェックを入れる・外す(その部分の、記録地点の間のチェックもまとめて変える: splitRoute)
function setPartChecked(segment, part, checked) {
  part.checked = checked;
  segment.spanChecked.fill(checked, ...partSpans(part));
}

// 撮影日時 ms に最も近い時刻の記録地点の番号(記録時刻の無い地点は除く)
function nearestPointIndex(points, ms) {
  let best = -1;
  let bestDiff = Infinity;
  points.forEach((p, i) => {
    if (p.timeMs === null) return;
    const diff = Math.abs(p.timeMs - ms);
    if (diff < bestDiff) {
      best = i;
      bestDiff = diff;
    }
  });
  return best;
}

// 経路のチェックの状態: 'all'(すべての部分を保存する)・'some'(一部だけ)・'none'(保存しない)
function routeCheckState(segment) {
  const count = segment.parts.filter((p) => p.checked).length;
  if (count === segment.parts.length) return 'all';
  return count === 0 ? 'none' : 'some';
}

// 経路のすべての部分のチェックを入れる・外す
function setRouteChecked(segment, checked) {
  for (const part of segment.parts) setPartChecked(segment, part, checked);
}

// 経路の保存する部分(applyRouteSelection の state.saveTrack に入れるもの)。
// すべて保存するなら経路そのもの。一部だけなら、続いている保存する部分ごとに1本の経路にしたもの
// (partial が true。記録地点は元の <trkpt> を書き写す: merge-writer.js)。保存しないなら []
function savedPieces(segment) {
  const runs = [];
  for (const part of segment.parts) {
    if (!part.checked) continue;
    const prev = runs.at(-1);
    if (prev && prev.to === part.from) prev.to = part.to;
    else runs.push({ from: part.from, to: part.to });
  }
  if (runs.length === 1 && runs[0].from === 0 && runs[0].to === segment.points.length - 1) return [segment];
  return runs.map(({ from, to }) => {
    const points = segment.points.slice(from, to + 1);
    return {
      ...summarize(points),
      source: segment.source,
      xmlNode: null,
      xmlPointNodes: points.map((p) => p.xmlNode),
      partial: true
    };
  });
}

// ===== 保存する写真・経路を選ぶ(KMZ・写真、GPX・経路のチェック) =====

// ファイル名の行の、番号の左のチェック(KMZ・GPX)。
// 外すと、そのファイルの写真・経路を一覧(写真の一覧・経路ごとの内訳)と地図に出さず、保存もしない。
// 入れ直すと、そのファイルの写真・経路のチェックをすべて入れる。
//   file: チェックの状態 checked を持つもの(KMZ は state.kmzFiles の1つ、GPX は readGpx の結果)
//   checkAll: そのファイルの写真・経路のチェックをすべて入れる関数、label: 「KMZ 1」など、what: '写真' か '経路'
//   onChange: チェックを変えたときに呼ぶ関数(onPhotoSelectionChange・onRouteSelectionChange)
function fileCheck({ file, checkAll, label, what, onChange }) {
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.className = 'file-check';
  box.checked = file.checked;
  box.disabled = state.busy;
  box.title = `チェックを外すと、この ${label.split(' ')[0]} の${what}を一覧に出さず、保存もしません`;
  box.setAttribute('aria-label', `${label} の${what}を一覧に出して保存する`);
  box.addEventListener('change', () => {
    file.checked = box.checked;
    if (file.checked) checkAll();
    box.closest('.file-line').classList.toggle('is-off', !file.checked);
    onChange();
  });
  return box;
}

// 写真・KMZ のチェックを変えたら、写真の一覧・経路ごとの内訳(経路を分ける写真と、その No.・名称)・地図・保存される内容を
// 合わせる(地図の中心・縮尺は変えない。写真の一覧は作り直さずに、行ごとに合わせる: チェックのフォーカスを失わないように)
function onPhotoSelectionChange() {
  applyPhotoSelection();
  renderRouteTable();
  showMap({ fit: false });
  renderSavePreview();
}

// 経路・GPX のチェックを変えたら、経路ごとの内訳・地図・保存される内容を合わせる(onPhotoSelectionChange と同じく)
function onRouteSelectionChange() {
  applyRouteSelection();
  showMap({ fit: false });
  renderSavePreview();
}

// チェックから、保存する経路(state.saveTrack)を決め直し、経路ごとの内訳と、右の分けた経路の枠の表示
// (行を出すか・行を薄くするか・経路のチェックの表し方・「展開」のボタン・枠を出すか)を合わせる。
// 保存する経路は、チェックを入れた GPX の、チェックを入れた部分
// (一部だけ保存する経路は、続いている部分ごとに1本の経路にする: savedPieces)。
// 経路の番号(1-1・1-1-1 など)は付け直さない(地図の表示の名前と同じ番号のままにする)
function applyRouteSelection() {
  const segments = (state.track?.files ?? []).flatMap((f) => f.segments);
  state.saveTrack = buildTrack(segments.filter((s) => s.source.checked).flatMap(savedPieces));
  // 分けた経路の枠を出すのは、展開している経路の GPX にチェックがあり、その経路を写真で分けられるとき
  const expanded = state.expandedRoute;
  const panelShown = !!expanded && expanded.source.checked && state.partRows.length > 0;
  for (const { source, segment, tr, check, expand } of state.routeRows) {
    tr.hidden = !source.checked;
    if (!segment) continue;
    // 経路のチェック: すべての部分を保存するなら入れ、一部だけなら「−」(indeterminate)、保存しないなら外す
    const checkState = routeCheckState(segment);
    check.checked = checkState === 'all';
    check.indeterminate = checkState === 'some';
    tr.classList.toggle('is-unchecked', checkState === 'none');
    // 枠に出している経路は、行に色を付け、ボタンを「閉じる」にする
    const open = panelShown && segment === expanded;
    tr.classList.toggle('is-expanded', open);
    expand.textContent = open ? '閉じる' : '展開 ▸';
    expand.setAttribute('aria-expanded', String(open));
  }
  for (const { part, tr, check } of state.partRows) {
    check.checked = part.checked;
    tr.classList.toggle('is-unchecked', !part.checked);
  }
  // GPX のチェックをすべて外したら、経路ごとの内訳の代わりに案内を出す
  const anyShown = state.routeRows.some((row) => !row.tr.hidden);
  $('segTableWrap').hidden = !anyShown;
  $('segNone').hidden = anyShown || state.routeRows.length === 0;
  $('partPanel').hidden = !panelShown;
}

// チェックから、保存する写真(state.saveAlbum)と、写真ごとの保存の通し番号(No.)・名称・ファイル名を決め直し、
// 写真の一覧の表示(行を出すか・No. など)と、「保存される内容」の写真のファイル名の一覧を合わせる。
// 保存する写真は、チェックを入れた KMZ の、チェックを入れた写真。No. は保存する写真だけに、保存の順で 1 から付ける
// (保存するファイル名・Excel の No. と同じ番号。保存しない写真には付けない)
function applyPhotoSelection() {
  const files = state.kmzFiles
    .filter((f) => f.checked)
    .map((f) => {
      const photos = f.photos.filter((p) => p.checked);
      // 元の KMZ の写真をすべて保存するか(そうなら、KMZ が1つのときは元のファイルのまま保存できる: naming.js の buildSavePlan)
      return { ...f, photos, whole: f.whole && photos.length === f.photos.length };
    })
    .filter((f) => f.photos.length > 0);
  const saveAlbum = buildAlbum(files);
  state.saveAlbum = saveAlbum;

  const planned = saveAlbum ? planPhotos(saveAlbum) : [];
  const planOf = new Map(planned.map((p, i) => [saveAlbum.photos[i], p]));
  for (const row of state.photoRows) {
    const plan = planOf.get(row.photo);
    row.no = plan ? plan.no : null;
    row.displayName = plan ? plan.displayName : displayNameOf(row.photo, null);
    row.fileName = plan ? plan.fileName : buildPhotoFileName(null, row.photo);
    updatePhotoRow(row);
  }
  // KMZ のチェックをすべて外したら、写真の一覧の代わりに案内を出す
  const anyShown = state.photoRows.some((row) => row.file.checked);
  $('photoTableWrap').hidden = !anyShown;
  $('photoNone').hidden = anyShown || state.photoRows.length === 0;

  // 写真のファイル名の一覧(名前を変えても変わらないので、チェックを変えたときだけ作る。出すかどうかは renderSavePreview)
  $('savePhotosSummary').textContent = `写真のファイル名を見る(${planned.length} 枚)`;
  $('savePhotoList').replaceChildren(...planned.map((p) => {
    const li = document.createElement('li');
    li.textContent = p.fileName;
    return li;
  }));
}

// ===== 地図 =====
// 写真の撮影場所と、移動経路の記録地点をすべてマーカーで出す(KMZ・GPX のどちらかがあるときだけ)。
// 写真は、写真の一覧に出している写真(チェックを入れた KMZ の写真)、経路は、経路ごとの内訳に出している経路
// (チェックを入れた GPX の経路)。保存しない写真・経路は、別の色(UNSAVED_COLOR)にする。
// fit が false なら、地図の中心・縮尺は今のままにする(KMZ・GPX をクリアしたとき・チェックを変えたとき)。
// 「内容を確かめる」が表示されてから呼ぶこと(隠れていると地図の大きさを測れない)。
// 地図を別ウインドウで開いていれば、そちらにも同じ内容を出す(map-window.js)
function showMap({ fit = true } = {}) {
  const hasData = !!state.album || !!state.track;
  $('mapBlock').hidden = !hasData;
  // 地図を出している間は、画面の幅いっぱいに広げる(広がった分は GPX・地図の列に回る: style.css)
  document.body.classList.toggle('is-wide', hasData && canShowMap());
  if (!hasData) {
    sendToMapWindow(null); // 別ウインドウには、表示する地点が無いことを出す
    return;
  }
  if (!canShowMap()) {
    $('map').hidden = true;
    $('mapLegend').hidden = true;
    $('mapError').hidden = false;
    return;
  }

  // 経路は、経路ごとの内訳に出している経路(チェックを入れた GPX の経路)。番号・色は内訳と同じ(GPX の番号 i で決める)。
  // 写真の撮影場所で分けた経路は、分けた部分(1-1-1 など)ごとに描く(部分ごとに、保存するかで色が変わるため)
  const files = (state.track?.files ?? []).map((f, i) => ({ ...f, i })).filter((f) => f.source.checked);
  const pieces = files.flatMap(({ i, segments }) => segments.flatMap((segment, j) => {
    const label = segmentNo(i, j);
    if (segment.parts.length < 2) return [{ i, label, saved: segment.parts[0].checked, points: segment.points }];
    return segment.parts.map((part, k) => ({ i, label: `${label}-${k + 1}`, saved: part.checked, points: part.summary.points }));
  }));
  const unsavedRoutes = pieces.filter((piece) => !piece.saved).length;
  const rows = state.photoRows.filter((row) => row.file.checked);
  const unsaved = rows.filter((row) => row.no === null).length;
  // マーカーに出す日時は、KMZ・GPX に記録された日時(日本時間。秒まで)
  const timeLabel = (ms) => (Number.isFinite(ms) ? formatJstDateTimeSeconds(ms) : '');
  // 写真は、マーカーを押したときに出す縮小版(thumb)と、別ウインドウで元の写真を大きく表示するための元の写真(blob)も渡す。
  // id は写真の一覧の行の key(No. はチェックで変わるので、写真を選ぶときは key で見分ける)
  const view = {
    photos: rows.map(({ key, photo: p, no, displayName }) => ({
      id: key, lat: p.lat, lng: p.lng, no, name: displayName, timeLabel: timeLabel(p.timeMs),
      thumb: p.thumb ? { blob: p.thumb.blob, width: p.thumb.width, height: p.thumb.height } : null,
      blob: p.blob
    })),
    tracks: pieces.map(({ i, label, saved, points }) => ({
      label,
      colorIndex: i,
      saved,
      points: points.map((p) => ({ lat: p.lat, lng: p.lng, timeLabel: timeLabel(p.timeMs) }))
    })),
    // 凡例: 写真の撮影場所(保存する写真・保存しない写真)と、GPX(1, 2 …)ごとの記録地点・保存しない経路の色
    // (GPX は、保存する経路が地図にあるものだけ)
    legend: [
      ...(rows.length > unsaved
        ? [{ color: PHOTO_COLOR, text: `写真の撮影場所(${rows.length - unsaved} 枚)`, kind: 'photo' }]
        : []),
      ...(unsaved > 0
        ? [{ color: UNSAVED_COLOR, text: `保存しない写真の撮影場所(${unsaved} 枚)`, kind: 'photo' }]
        : []),
      ...files
        .filter(({ i }) => pieces.some((piece) => piece.i === i && piece.saved))
        .map(({ i }) => ({ color: trackColor(i), text: `GPX ${fileNo(i)} の移動経路・記録地点`, kind: 'track' })),
      ...(unsavedRoutes > 0
        ? [{ color: UNSAVED_COLOR, text: `保存しない移動経路(${unsavedRoutes} 本)`, kind: 'track' }]
        : [])
    ]
  };
  // 地図の写真のマーカーを押したら、写真の一覧のその行に枠を付ける。出した縮小版を押したら、
  // 写真の一覧の「拡大表示」と同じく、元の写真を大きく表示する
  const selectOnMap = (p) => selectPhoto(p.id, 'map');
  const openPhotoOnMap = (p) => openPhoto(state.photoRows.find((row) => row.key === p.id));
  // 地図の右上に「別ウインドウで開く」を出す
  const windowLink = { href: MAP_WINDOW_PAGE, target: MAP_WINDOW_NAME, open: openMapWindow };
  updateMap($('map'), view, { fit, selectPhoto: selectOnMap, openPhoto: openPhotoOnMap, windowLink });
  renderLegend($('mapLegend'), view.legend);
  sendToMapWindow(view, { fit });
}

function objectUrl(blob) {
  const url = URL.createObjectURL(blob);
  state.urls.push(url);
  return url;
}

function cell(text, className) {
  const td = document.createElement('td');
  td.className = className;
  td.textContent = text;
  return td;
}

// 写真の一覧の1行(row は state.photoRows の1つ): 1列目にチェック・No.(保存の通し番号)・名称・撮影日時・緯度, 経度を
// 1行ずつ、2列目に写真(押すと、地図でその写真の場所に縮小版を出す: selectPhoto)、3列目にボタン(拡大表示・縮小版をコピー・
// 写真を保存)。チェックで変わるところ(行を出すか・No.・名称・ボタンの説明など)は updatePhotoRow で合わせる
function photoRow(row) {
  const { photo } = row;
  const tr = document.createElement('tr');
  tr.dataset.key = String(row.key);

  const infoCell = cell('', 'col-info');
  const line = (text, className) => {
    const div = document.createElement('div');
    div.className = className;
    div.textContent = text;
    infoCell.append(div);
    return div;
  };
  // No. の左のチェック(入れた写真だけを保存する)。No. の文字を押しても切り替えられる
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.className = 'photo-check';
  check.disabled = state.busy;
  check.title = 'チェックを入れた写真だけを、「保存する」で保存します';
  check.addEventListener('change', () => {
    photo.checked = check.checked;
    onPhotoSelectionChange();
  });
  const noText = document.createElement('span');
  const noLine = document.createElement('label');
  noLine.className = 'info-no';
  noLine.append(check, noText);
  infoCell.append(noLine);
  const nameLine = line('', 'info-name');
  const hasTime = Number.isFinite(photo.timeMs);
  const timeLine = line(hasTime ? formatJstDateTime(photo.timeMs) : '(撮影日時なし)', 'info-time');
  if (!hasTime) timeLine.classList.add('is-empty');
  line(`${photo.lat.toFixed(6)}, ${photo.lng.toFixed(6)}`, 'info-pos');

  const thumbCell = cell('', 'col-thumb');
  let thumbButton = null;
  if (photo.thumb) {
    thumbButton = document.createElement('button');
    thumbButton.type = 'button';
    thumbButton.className = 'thumb-button';
    thumbButton.title = '地図で、この写真の場所を表示';
    const img = document.createElement('img');
    img.src = objectUrl(photo.thumb.blob);
    img.alt = '';
    img.width = photo.thumb.width;
    img.height = photo.thumb.height;
    thumbButton.append(img);
    thumbButton.addEventListener('click', () => selectPhoto(row.key, 'list'));
    thumbCell.append(thumbButton);
  } else {
    const span = document.createElement('span');
    span.className = 'thumb-missing';
    span.textContent = 'この形式は表示できません';
    thumbCell.append(span);
  }

  // 表示できない形式(縮小版を作れなかった写真)は、拡大表示・コピーができない(保存はできる)
  const notViewable = photo.thumb ? '' : 'この形式は表示できません';
  const noCopy = canCopyImage
    ? notViewable
    : 'このブラウザでは縮小版をコピーできません(Chrome・Edge などで使えます)';
  const saveButton = actionButton('写真を保存', '', '', () => saveImage(photo.blob, row.fileName));
  const actions = document.createElement('div');
  actions.className = 'photo-actions';
  actions.append(
    actionButton('拡大表示', '元の写真を大きく表示します', notViewable, () => openPhoto(row)),
    actionButton('縮小版をコピー',
      `写真の縮小版(長辺 ${THUMB_LONG_SIDE}px まで。左の写真・Excel の画像と同じもの)をコピーします。` +
      'そのまま貼り付けて使えます(元の画質の写真は「写真を保存」か、保存した photos フォルダの写真を使ってください)',
      noCopy, (button) => onCopyImage(button, photo.thumb.blob)),
    saveButton
  );
  const actionsCell = cell('', 'col-actions');
  actionsCell.append(actions);

  tr.append(infoCell, thumbCell, actionsCell);
  row.tr = tr;
  row.el = { check, no: noText, name: nameLine, thumb: thumbButton, actions: [...actions.children], save: saveButton };
  return tr;
}

// 写真の一覧の行(row)の表示を、チェックの状態と No.・名称・ファイル名に合わせる(applyPhotoSelection から呼ぶ)。
// KMZ のチェックを外した写真の行は隠す。チェックを外した写真は、No. の代わりに「保存しない」と出し、行を薄くする
function updatePhotoRow(row) {
  const { photo, tr, el } = row;
  tr.hidden = !row.file.checked;
  tr.classList.toggle('is-unchecked', !photo.checked);
  el.check.checked = photo.checked;
  el.no.textContent = row.no === null ? '保存しない' : `No.${row.no}`;
  const label = photoLabel(row);
  el.check.setAttribute('aria-label', `保存する: ${label}`);
  el.name.textContent = row.displayName;
  el.name.classList.toggle('is-fallback', !photo.name);
  el.name.title = row.no === null ? '' : `保存するファイル名: ${row.fileName}`;
  el.thumb?.setAttribute('aria-label', `${row.displayName} の場所を地図で表示`);
  for (const button of el.actions) button.setAttribute('aria-label', `${button.dataset.action}: ${label}`);
  el.save.title = `元の写真を「${row.fileName}」としてダウンロードします`;
}

// 写真の呼び名(「No.3 箕面大滝」。保存しない写真は No. を付けない)
function photoLabel(row) {
  return row.no === null ? row.displayName : `No.${row.no} ${row.displayName}`;
}

// 写真の一覧のボタン。disabledReason があれば押せなくし、理由をツールチップに出す。
// 読み上げ用の名前(どの写真のボタンか)は、updatePhotoRow で付ける
function actionButton(label, title, disabledReason, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn-mini';
  button.textContent = label;
  button.dataset.action = label;
  button.title = disabledReason || title;
  button.disabled = !!disabledReason;
  button.addEventListener('click', () => onClick(button));
  return button;
}

// 画像をクリップボードにコピーし、結果をボタンの文字で知らせる。
// 押した操作の中でコピーを始める必要があるため、copyImage は待たずにすぐ呼ぶ
async function onCopyImage(button, blob) {
  try {
    await copyImage(blob);
    flashButton(button, 'コピーしました');
  } catch (err) {
    console.error(err);
    flashButton(button, 'コピー失敗', 2500);
  }
}

// 元の写真を大きく表示する(row は state.photoRows の1つ)
function openPhoto(row) {
  const { photo } = row;
  row.fullUrl ??= objectUrl(photo.blob);
  $('dialogImage').src = row.fullUrl;
  $('dialogImage').alt = row.displayName;
  const time = Number.isFinite(photo.timeMs) ? `  ${formatJstDateTime(photo.timeMs)}` : '';
  const no = row.no === null ? '' : `No.${row.no}  `;
  $('dialogCaption').textContent = `${no}${row.displayName}${time}`;
  $('photoDialog').showModal();
}

// ===== 写真を選ぶ(写真の一覧と地図を結ぶ) =====
// 写真の一覧のその写真(行の key)の行に枠を付け(ほかの行の枠は外す)、地図(画面と、開いていれば別ウインドウ)に
// その写真の縮小版の吹き出しを出す。枠は、ほかの写真を選ぶか、KMZ を読み込み直す・クリアするまで残す
// (吹き出しを閉じても残す)。from はどこで選んだか:
//   'list'   … 写真の一覧の写真を押した。画面の地図が見えるようにスクロールする
//   'map'    … 画面の地図のマーカーを押した。スクロールはしない(地図が見えなくならないように)
//   'window' … 別ウインドウの地図のマーカーを押した。スクロールはしない
function selectPhoto(key, from) {
  for (const tr of $('photoRows').rows) tr.classList.toggle('is-selected', Number(tr.dataset.key) === key);
  if (from === 'list' && !$('mapBlock').hidden && canShowMap()) {
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    $('map').scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
  }
  // マーカーを押した地図には、もう吹き出しが出ている(出ていれば、そのままにする)
  openPhotoPopup(key);
  selectInMapWindow(key);
}

// ===== 保存 =====
// 保存の設定(名前・保存するもの・保存先)と、保存される内容(フォルダ・ファイルの木)。
// 名前やチェックを変えるたびに、保存される内容を作り直す(renderSavePreview)。
// 保存ボタンを押したときは、画面に出している内容と同じ規則(naming.js の buildSavePlan)で保存する。

function setupSaveForm() {
  $('saveName').addEventListener('input', () => {
    state.save.edited = $('saveName').value !== state.save.defaultName;
    renderSavePreview();
  });
  $('btnResetName').addEventListener('click', () => setSaveName(state.save.defaultName));
  // 候補を押したら、欄の名前をその候補にする(そこから続けて直せる)
  $('nameCandidates').addEventListener('click', (e) => {
    const button = e.target.closest('button[data-name]');
    if (button && !button.disabled) setSaveName(button.dataset.name);
  });
  for (const key of ['includeKmz', 'includeGpx']) {
    $(key).addEventListener('change', () => {
      state.save[key] = $(key).checked;
      renderSavePreview();
    });
  }
}

function setSaveName(name) {
  $('saveName').value = name;
  state.save.edited = name !== state.save.defaultName;
  renderSavePreview();
}

// 読み込んだ内容が変わったら(読み込み・クリア)、名前の既定値と候補を作り直す。
// 名前の既定値と候補は、チェックに関わらず、読み込んだすべての KMZ・GPX から作る(チェックを変えても名前が変わらないように)。
// 利用者が名前を変えていなければ、名前も既定値に合わせる(変えていれば、そのまま残す)。
// KMZ・GPX をすべてクリアしたら「保存する」を隠し、名前を変えたことも忘れる
function refreshSaveSection() {
  const { album, track } = state;
  const hasData = !!album || !!track;
  $('outputSection').hidden = !hasData;
  showResult('');
  if (!hasData) {
    state.save.edited = false;
    return;
  }

  const nowMs = Date.now();
  state.save.defaultName = defaultSaveName(album, track, nowMs);
  if (!state.save.edited) $('saveName').value = state.save.defaultName;
  const label = document.createElement('span');
  label.className = 'name-candidates-label';
  label.textContent = '候補:';
  $('nameCandidates').replaceChildren(label, ...saveNameCandidates(album, track, nowMs).map((name) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn-chip';
    button.dataset.name = name;
    button.textContent = name;
    button.title = `名前を「${name}」にします`;
    return button;
  }));
  renderSavePreview();
}

// 名前・チェック・保存先から、保存される内容(木)を作り直し、保存ボタンを押せるかを決める。
// 写真・経路は、保存する写真・経路(写真の一覧・経路ごとの内訳でチェックを入れたもの: state.saveAlbum・state.saveTrack)だけ
function renderSavePreview() {
  const { album, saveAlbum, track, saveTrack, busy } = state;
  if (!album && !track) return;
  const input = $('saveName');
  const check = checkSaveName(input.value);

  // 名前について知らせること(使えない文字は除き、長すぎれば切る。どちらも保存される内容の木に反映する)
  const notes = [];
  if (check.removed.length > 0) {
    const chars = [...new Set(check.removed.map((c) => (/[\u0000-\u001f\u007f]/.test(c) ? '制御文字' : `「${c}」`)))];
    notes.push(`${chars.join('')}は名前に使えないため除きます。`);
  }
  if (check.truncated) notes.push(`名前は ${MAX_NAME_LENGTH} 文字までにします(それより後は除きます)。`);
  if (!check.name) notes.push('名前を入力してください。');
  const note = $('saveNameNote');
  note.textContent = notes.join('');
  note.hidden = notes.length === 0;
  note.dataset.kind = check.name ? 'guide' : 'error';
  input.setAttribute('aria-invalid', String(!check.name));
  input.disabled = busy;
  $('btnResetName').disabled = busy || input.value === state.save.defaultName;
  for (const button of $('nameCandidates').querySelectorAll('button')) {
    button.disabled = busy;
    button.setAttribute('aria-pressed', String(button.dataset.name === input.value));
  }

  // 保存するもの: KMZ(Excel・写真・KMZ)と GPX。読み込んでいない種類は押せなくし、チェックも外して見せる
  setIncludeCheck('includeKmz', album ? album.files.length : 0, state.save.includeKmz, busy);
  setIncludeCheck('includeGpx', track ? track.files.length : 0, state.save.includeGpx, busy);

  // 保存される内容。名前が空のときは「（名前未入力）」と薄く出す(保存ボタンは押せない)
  const plan = buildSavePlan({
    album: saveAlbum,
    track: saveTrack,
    name: check.name || '（名前未入力）',
    includeKmz: state.save.includeKmz,
    includeGpx: state.save.includeGpx
  });
  const noName = !check.name;
  const contents = [];
  if (plan.xlsxFileName) {
    contents.push(treeItem(plan.xlsxFileName, '写真の一覧(Excel)', 'file', [], noName));
    contents.push(treeItem(PHOTOS_DIR, `写真 ${plan.photos.length} 枚(元の画質のまま)`, 'folder'));
  }
  $('savePhotos').hidden = plan.photos.length === 0; // 写真を保存しないときは、写真のファイル名の一覧も出さない
  // KMZ・GPX は、元のファイルのまま保存できる(写真・経路をすべて保存するファイルが1つだけの)とき以外は、
  // 保存する写真・経路だけで1つにまとめたもの。all は、読み込んだ写真・経路をすべて保存するか
  const sourceNote = (kind, what, { count, original }, all) => {
    if (original) return `読み込んだ ${kind}(元のファイルのまま)`;
    if (count > 1 && all) return `読み込んだ ${kind} ${count} ファイルを1つにまとめたもの`;
    return count === 1
      ? `読み込んだ ${kind} から、保存する${what}だけを入れたもの`
      : `読み込んだ ${kind} ${count} ファイルの、保存する${what}を1つにまとめたもの`;
  };
  if (plan.kmz) {
    const note = sourceNote('KMZ', '写真', plan.kmz, saveAlbum.photos.length === album.photos.length);
    contents.push(treeItem(plan.kmz.fileName, note, 'file', [], noName));
  }
  if (plan.gpx) {
    // 経路の一部だけを保存する(写真の撮影場所で分けた経路のチェックを外した)ときは、すべてを保存しない
    const all = !saveTrack.segments.some((s) => s.partial) && saveTrack.segments.length === track.segments.length;
    const note = sourceNote('GPX', '経路', plan.gpx, all);
    contents.push(treeItem(plan.gpx.fileName, note, 'file', [], noName));
  }
  const zipName = `${plan.folderName}.zip`;
  if (canSaveToFolder) {
    const dir = currentSaveDir();
    $('saveTree').replaceChildren(treeItem(dir ? dir.name : '（未指定）', '保存先フォルダ', 'folder', [
      treeItem(plan.folderName, '新しく作るフォルダ', 'folder', contents, noName)
    ], !dir));
    $('saveTreeNote').textContent =
      '「フォルダに保存」では、同じ名前のフォルダが既にあるときは上書きせず、「名前 (2)」のように番号を付けて作ります。' +
      `「ZIP でダウンロード」では、このフォルダの中身を「${zipName}」にまとめてダウンロードします。`;
  } else {
    $('saveTree').replaceChildren(treeItem('ダウンロード', 'ダウンロード先', 'folder', [
      treeItem(zipName, 'ZIP ファイル', 'zip', contents, noName)
    ]));
    $('saveTreeNote').textContent = '同じ名前のファイルが既にあるときは、ブラウザが番号を付けた名前にします。';
  }

  // 保存ボタンを押せないときは、理由をボタンの下に出す
  const loadedKinds = [album && 'KMZ', track && 'GPX'].filter(Boolean).join(' か ');
  // KMZ・GPX を保存するのに、チェックを入れた写真・経路が無いもの(「写真」「経路」「写真・経路」)
  const unchecked = [
    album && state.save.includeKmz && !saveAlbum && '写真',
    track && state.save.includeGpx && !saveTrack && '経路'
  ].filter(Boolean).join('・');
  const reason = noName
    ? '名前を入力すると保存できます。'
    : contents.length === 0
      ? (unchecked
        ? `保存する${unchecked}がありません。「内容を確かめる」で、保存する${unchecked}にチェックを入れてください。`
        : `保存するものがありません。「保存するもの」の ${loadedKinds} にチェックを入れてください。`)
      : '';
  $('saveBlocked').textContent = reason;
  $('saveBlocked').hidden = !reason;
  $('btnSaveFolder').disabled = busy || !!reason;
  $('btnSaveZip').disabled = busy || !!reason;
}

// 「保存するもの」のチェック。count はその種類の読み込んだファイルの数(0 なら押せなくし、チェックを外して見せる)
function setIncludeCheck(id, count, wanted, busy) {
  const box = $(id);
  box.checked = count > 0 && wanted;
  box.disabled = busy || count === 0;
  $(`${id}Count`).textContent = count > 0 ? `(${count} ファイル)` : '(読み込んでいません)';
}

// 木の1項目(名前・説明・中身)。kind は 'folder' | 'zip' | 'file'(アイコンの違い: style.css)。
// unset が true なら、まだ決まっていないもの(保存先が未指定・名前が空)として薄く出す
function treeItem(name, note, kind, children = [], unset = false) {
  const li = document.createElement('li');
  li.className = `is-${kind}`;
  if (unset) li.classList.add('is-unset');
  const nameEl = document.createElement('span');
  nameEl.className = 'tree-name';
  nameEl.textContent = name;
  li.append(nameEl);
  if (note) {
    const noteEl = document.createElement('span');
    noteEl.className = 'tree-note';
    noteEl.textContent = note;
    li.append(noteEl);
  }
  if (children.length > 0) {
    const ul = document.createElement('ul');
    ul.append(...children);
    li.append(ul);
  }
  return li;
}

// 保存先の表示(ブラウザからはフォルダの名前だけが分かり、場所(パス)は分からない)。
// 未指定なら「（未指定）」を薄く表示し、「クリア」を押せないようにする(項目名が「保存先フォルダ」なので、
// それだけで分かる)。保存される内容の木の先頭も合わせる
function updateSaveDirLabel() {
  const dir = currentSaveDir();
  $('saveDirName').textContent = dir ? dir.name : '（未指定）';
  $('saveDirName').classList.toggle('is-unset', !dir);
  $('btnClearSaveDir').disabled = state.busy || !dir;
  renderSavePreview();
}

async function onPickSaveDir() {
  if (state.busy) return;
  showResult('');
  try {
    const dir = await pickSaveDir();
    if (dir) showResult(`保存先フォルダを「${dir.name}」にしました。`, 'ok');
  } catch (err) {
    // まだ何も書き込んでいないので、失敗ではなく次の操作の案内として伝える
    showResult(err.message || '保存先フォルダを選べませんでした。もう一度「保存先フォルダを指定」を押してください。', 'guide');
  } finally {
    updateSaveDirLabel();
  }
}

async function onClearSaveDir() {
  if (state.busy || !currentSaveDir()) return;
  await clearSaveDir();
  updateSaveDirLabel();
  showResult('保存先フォルダの指定をクリアしました(フォルダや写真は消えていません)。', 'ok');
}

async function onSaveFolder() {
  if (state.busy) return;
  const output = prepareOutput();
  if (!output) return;
  showResult('');
  // 保存先が未指定なら、失敗ではなく次の操作の案内として伝える
  if (!currentSaveDir()) {
    showResult('保存先フォルダが指定されていません。「保存先フォルダを指定」で指定してください。', 'guide');
    return;
  }

  // 書き込みの権限の確認は、押した直後に出す(Excel の作成より先に。間に時間のかかる処理を挟むと止められる)
  let parent;
  try {
    parent = await prepareSaveDir();
  } catch (err) {
    // 許可されなかった・保存先が見つからないなど。まだ何も書き込んでいないので案内として伝える
    showResult(err.message || '保存先フォルダを使えませんでした。「保存先フォルダを指定」で指定し直してください。', 'guide');
    return;
  } finally {
    updateSaveDirLabel();
  }

  const { folderName } = output.plan;
  await runOutput(output, async (entries, onFileDone) => {
    const name = await saveToFolder(parent, folderName, entries, onFileDone);
    const renamed = name !== folderName ? '同じ名前のフォルダが既にあったため、番号を付けた名前にしました。' : '';
    return `「${parent.name}」の中に「${name}」フォルダを作り、保存しました。${renamed}`;
  }, 'ファイルを保存中…');
}

async function onSaveZip() {
  if (state.busy) return;
  const output = prepareOutput();
  if (!output) return;
  showResult('');
  const { folderName, xlsxFileName } = output.plan;
  const zipName = `${folderName}.zip`;
  await runOutput(output, async (entries, onFileDone) => {
    const blob = await buildZipBlob(entries, onFileDone);
    downloadBlob(blob, zipName);
    const howToOpen = xlsxFileName
      ? `ZIP を展開してから「${xlsxFileName}」を開いてください(展開せずに開くと、Excel のリンクから写真を開けません)。`
      : '';
    return `「${zipName}」をダウンロードしました。${howToOpen}`;
  }, 'ZIP を作成中…');
}

// 保存する内容を、押した時点の名前・チェックで決める(画面の「保存される内容」と同じ規則)。
// 写真・経路は、写真の一覧・経路ごとの内訳でチェックを入れたものだけ(album は state.saveAlbum、track は state.saveTrack)。
// 名前が空・保存するファイルが無いときは null(保存ボタンは押せなくしてあるが、念のため確かめる)
function prepareOutput() {
  const name = checkSaveName($('saveName').value).name;
  if (!name) return null;
  const plan = buildSavePlan({
    album: state.saveAlbum,
    track: state.saveTrack,
    name,
    includeKmz: state.save.includeKmz,
    includeGpx: state.save.includeGpx
  });
  if (!plan.xlsxFileName && !plan.kmz && !plan.gpx) return null;
  return { album: state.saveAlbum, track: state.saveTrack, nowMs: Date.now(), plan };
}

// 保存の共通処理: Excel を作り(KMZ を保存するとき)、KMZ・GPX をそろえ(元のファイルのまま保存できなければ1つにまとめる)、
// 保存する内容(entries)を save に渡す。save(entries, onFileDone) は完了メッセージを返す。
// 進み具合は、保存したファイルの数で出す
async function runOutput(output, save, label) {
  setBusy(true);
  const { album, track, nowMs, plan } = output;
  try {
    const entries = [];
    if (plan.xlsxFileName) {
      showProgress('Excel を作成中…');
      entries.push({ path: plan.xlsxFileName, data: await buildWorkbookBlob(album, plan, nowMs) });
      entries.push(...plan.photos.map((p) => ({ path: `${PHOTOS_DIR}/${p.fileName}`, data: p.bytes })));
    }
    if (plan.kmz) {
      let data = album.files[0].kmzBytes;
      if (!plan.kmz.original) {
        showProgress('KMZ をまとめています…');
        data = await buildMergedKmz(plan.photos, plan.folderName);
      }
      entries.push({ path: plan.kmz.fileName, data });
    }
    if (plan.gpx) {
      const data = plan.gpx.original ? track.files[0].source.bytes : buildMergedGpx(track, plan.folderName);
      entries.push({ path: plan.gpx.fileName, data });
    }

    const total = entries.length;
    let done = 0;
    showProgress(label, 0, total);
    const message = await save(entries, () => {
      done++;
      showProgress(label, done, total);
    });
    showResult(message, 'ok');
  } catch (err) {
    console.error(err);
    const partial = err?.partialFolder
      ? `「${err.partialFolder}」フォルダには一部のファイルだけが保存されています。`
      : '';
    showResult(`保存できませんでした(${err?.message || err})。${partial}`, 'error');
  } finally {
    hideProgress();
    setBusy(false);
  }
}

// ===== 表示の切り替え =====
function setBusy(busy) {
  state.busy = busy;
  for (const id of ['btnPickFile', 'btnClearAll', 'btnClearKmz', 'btnClearGpx', 'btnPickSaveDir']) {
    $(id).disabled = busy;
  }
  // KMZ・写真、GPX・経路のチェック(保存の途中で、保存する写真・経路を変えないように)
  for (const box of document.querySelectorAll('.file-check, .photo-check, .seg-check')) box.disabled = busy;
  // 保存先の「クリア」と、保存の設定・保存ボタンは、ほかの条件でも押せなくするので別に扱う
  updateSaveDirLabel();
  $('dropZone').classList.toggle('is-disabled', busy);
  document.body.classList.toggle('is-busy', busy);
}

// 読み込みの結果を出す。lines は [{ message, kind }](1ファイル1行。kind は省くと 'info')。
// KMZ と GPX を一緒に読み込んだとき、片方だけ失敗しても、それぞれの結果が分かるよう行を分ける
function showStatus(lines) {
  $('loadStatus').replaceChildren(...lines.map(({ message, kind = 'info' }) => {
    const p = document.createElement('p');
    p.className = 'message';
    p.dataset.kind = kind;
    p.textContent = message;
    return p;
  }));
}

function showResult(message, kind = 'info') {
  const el = $('resultMessage');
  el.textContent = message;
  el.dataset.kind = kind;
  el.hidden = !message;
}

// total を省くと、件数を出さずに「処理中」の表示(進み具合の分からないバー)にする
function showProgress(label, done, total) {
  const bar = $('progressBar');
  $('progress').hidden = false;
  if (total === undefined) {
    bar.removeAttribute('value');
    $('progressText').textContent = label;
    return;
  }
  bar.max = Math.max(1, total);
  bar.value = done;
  $('progressText').textContent = `${label} ${done} / ${total}`;
}

function hideProgress() {
  $('progress').hidden = true;
}
