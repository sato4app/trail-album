// GPX の解析(移動経路の読み込み)
// GPX は移動経路(トラック)を記録した XML。主な入力は minoh-hiking の移動経路の出力で、構成は次のとおり:
//   <gpx><trk><name>ファイル名(拡張子なし)</name>
//     <trkseg><trkpt lat="…" lon="…"><time>UTC の ISO 8601</time></trkpt>…</trkseg>  … 記録1回ごとに1本
//   </trk></gpx>
// minoh-hiking の読み込みと同じく、trkseg 1本を1本の経路として扱う。trkseg を持たない GPX への保険として、
// その場合は文書順の trkpt 全体を1本の経路にする。<time> は任意。
import { parseXml, firstChild, allDescendants, textOf } from './xml-utils.js';

// 利用者に理由を伝えるためのエラー(メッセージをそのまま画面に出す)
export class GpxError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GpxError';
  }
}

// 地球の半径[m]。minoh-hiking(Leaflet の distanceTo)と同じ値・同じ式にして、移動距離をそろえる
const EARTH_RADIUS_M = 6371000;

// 2地点間の距離[m](球面上の大円距離)
function distanceBetween(a, b) {
  const rad = Math.PI / 180;
  const sinDLat = Math.sin(((b.lat - a.lat) * rad) / 2);
  const sinDLng = Math.sin(((b.lng - a.lng) * rad) / 2);
  const h = sinDLat * sinDLat + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * sinDLng * sinDLng;
  return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

// GPX ファイル(File)を読み込み、移動経路の情報を返す。
//   { fileName, bytes, namespace, version, waypoints,
//     segments: [{ points: [{ lat, lng, timeMs, xmlNode }], distanceM, startMs, endMs, xmlNode, xmlPointNodes }] }
// 記録地点の xmlNode は元の <trkpt>(経路の一部だけを保存するとき、その部分の <trkpt> を書き写すのに使う: app.js)。
// segments は GPX の順。startMs・endMs は記録時刻の最初と最後(記録時刻が1つも無ければ null)。
// 「保存する」のために、次も持っておく(読み込んだ後に元のファイルを移動・削除しても保存できるように):
// - bytes: GPX そのもののバイト列(GPX が1つなら、元のファイルのまま保存する)
// - namespace・version・waypoints(直下の <wpt>)・経路ごとの xmlNode(元の <trkseg>。trkseg を持たない GPX では null で、
//   xmlPointNodes に <trkpt> の並び): GPX が2つ以上のとき、1つにまとめるのに使う。標高などの読み取っていない情報も
//   落とさないよう、要素をそのまま書き写す(merge-writer.js)
// 複数の GPX をまとめた合計(記録地点数・移動距離など)は merge.js の buildTrack で求める。
export async function readGpx(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const doc = parseXml(new TextDecoder('utf-8').decode(bytes));
  if (!doc || doc.documentElement.localName !== 'gpx') {
    throw new GpxError('GPX として読み込めませんでした。ファイルが壊れているか、GPX ではない可能性があります。');
  }

  let lists = allDescendants(doc, 'trkseg')
    .map((seg) => ({ xmlNode: seg, xmlPointNodes: null, points: readPoints(allDescendants(seg, 'trkpt')) }))
    .filter((list) => list.points.length > 0);
  if (lists.length === 0) {
    const nodes = allDescendants(doc, 'trkpt');
    const all = readPoints(nodes);
    if (all.length > 0) lists = [{ xmlNode: null, xmlPointNodes: nodes, points: all }];
  }
  if (lists.length === 0) {
    throw new GpxError('GPX の中に移動経路の記録地点(trkpt)が見つかりませんでした。');
  }

  const root = doc.documentElement;
  return {
    fileName: file.name,
    bytes,
    namespace: root.namespaceURI,
    version: root.getAttribute('version'),
    waypoints: Array.from(root.children).filter((el) => el.localName === 'wpt'),
    segments: lists.map(({ points, ...xml }) => ({ ...summarize(points), ...xml }))
  };
}

// <trkpt lat lon> の並びから記録地点を取り出す(位置の値が正しくない地点は除く)
function readPoints(nodes) {
  const points = [];
  for (const node of nodes) {
    const lat = parseFloat(node.getAttribute('lat'));
    const lng = parseFloat(node.getAttribute('lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    const timeText = textOf(firstChild(node, 'time'));
    const ms = timeText ? Date.parse(timeText) : NaN;
    points.push({ lat, lng, timeMs: Number.isFinite(ms) ? ms : null, xmlNode: node });
  }
  return points;
}

// 1本の経路(記録地点の並び points)の移動距離[m]と、記録時刻の最初と最後。
//   { points, distanceM, startMs, endMs }
// 経路を写真の撮影場所で分けたときの、分けた経路ごとの値にも使う(app.js)
export function summarize(points) {
  let distanceM = 0;
  for (let i = 1; i < points.length; i++) distanceM += distanceBetween(points[i - 1], points[i]);
  return { points, distanceM, ...timeRange(points.map((p) => p.timeMs)) };
}

// 時刻の最初と最後(null は除く)。記録地点が多くても使えるよう、Math.min(...配列) を使わずに数える
function timeRange(times) {
  let startMs = null;
  let endMs = null;
  for (const ms of times) {
    if (ms === null) continue;
    if (startMs === null || ms < startMs) startMs = ms;
    if (endMs === null || ms > endMs) endMs = ms;
  }
  return { startMs, endMs };
}
