"""KMZ の写真の撮影日時・位置・名前を、同じ名前の GPX の移動経路に記録地点として書き込む。

使い方:
    python gpx_add_photos.py <フォルダ> <ファイル名>
    例) python gpx_add_photos.py "E:\\…\\20261022-箕面川ダム" 20261022-箕面川ダム

    ファイル名は拡張子なしでも、.gpx / .kmz 付きでもよい。
    フォルダの中の「<ファイル名>.gpx」と「<ファイル名>.kmz」を使う。
    引数を省くと、フォルダとファイル名をたずねる。

動作:
    - KMZ の doc.kml にある写真(Placemark)ごとに、次の1行を GPX に入れる。
        <trkpt lat="緯度" lon="経度"><time>撮影日時</time><name>写真の名前</name></trkpt>
    - 行は、日時の順に並ぶ位置に挿入する。
      記録が複数(trkseg が複数)のときは、撮影日時を含む記録に入れる(どれにも含まれなければ、日時が最も近い記録)。
    - 撮影日時の小数点以下の桁が GPX の時刻より少ないときは、0 で埋めて桁をそろえる。
    - GPX に同じ時刻の記録地点があれば、新しい行は入れず、その行の緯度・経度・名前を写真のもので上書きする。
      (同じ KMZ で2回実行しても、行が増えることはない)
    - GPX は同じ名前で上書きする(元のファイルの控えは取らない)。
      書き込むのは追加・上書きした行だけで、それ以外の行・改行・字下げはそのまま残す。
"""

import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

# GPX の時刻に小数点以下が無いときに使う桁数(minoh-hiking の出力はミリ秒の3桁)
DEFAULT_FRACTION_DIGITS = 3

TIME_RE = re.compile(
    r'^\s*(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?\s*(Z|[+-]\d{2}:?\d{2})?\s*$'
)
TRKSEG_RE = re.compile(r'<trkseg\b[^>]*>(.*?)</trkseg>', re.S)
TRKPT_RE = re.compile(r'<trkpt\b[^>]*?(?:/>|>.*?</trkpt>)', re.S)
TRKPT_TIME_RE = re.compile(r'<time>\s*([^<]*?)\s*</time>')
TRKPT_NAME_RE = re.compile(r'<name>.*?</name>', re.S)


class AppError(Exception):
    """利用者に理由を伝えるためのエラー(メッセージをそのまま表示する)"""


@dataclass
class Photo:
    name: str
    time: datetime        # UTC
    fraction: str         # 元の小数点以下の数字(無ければ '')
    lat: str
    lon: str


@dataclass
class TrackPoint:
    start: int            # GPX テキスト内の <trkpt の位置
    end: int              # </trkpt> の直後の位置
    text: str
    time: datetime | None


@dataclass
class Segment:
    points: list          # TrackPoint の並び(GPX の順)

    def time_range(self):
        times = [p.time for p in self.points if p.time is not None]
        return (min(times), max(times)) if times else (None, None)


# ---------------------------------------------------------------- 日時

def parse_time(text):
    """ISO 8601 の日時を (UTC の datetime, 小数点以下の数字) にする。読めなければ (None, '')"""
    m = TIME_RE.match(text or '')
    if not m:
        return None, ''
    year, month, day, hour, minute, second = (int(v) for v in m.groups()[:6])
    fraction = m.group(7) or ''
    micro = int((fraction + '000000')[:6]) if fraction else 0
    tz = m.group(8)
    if tz in (None, 'Z'):
        offset = timedelta(0)
    else:
        sign = 1 if tz[0] == '+' else -1
        digits = tz[1:].replace(':', '')
        offset = sign * timedelta(hours=int(digits[:2]), minutes=int(digits[2:]))
    try:
        dt = datetime(year, month, day, hour, minute, second, micro, tzinfo=timezone(offset))
    except ValueError:
        return None, ''
    return dt.astimezone(timezone.utc), fraction


def format_time(photo, digits):
    """写真の撮影日時を GPX の書き方(UTC・末尾 Z)にする。小数点以下は digits 桁まで 0 で埋める"""
    digits = min(max(digits, len(photo.fraction)), 6)
    text = photo.time.strftime('%Y-%m-%dT%H:%M:%S')
    if digits > 0:
        text += '.' + f'{photo.time.microsecond:06d}'[:digits]
    return text + 'Z'


# ---------------------------------------------------------------- KMZ

def local(tag):
    return tag.rsplit('}', 1)[-1]


def child(el, name):
    return next((c for c in el if local(c.tag) == name), None)


def descendant(el, name):
    return next((c for c in el.iter() if local(c.tag) == name), None)


def read_kmz(path):
    """KMZ の doc.kml から写真(撮影日時と位置を持つ Placemark)を読み、撮影日時の順に返す"""
    try:
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
            kml_name = 'doc.kml' if 'doc.kml' in names else next(
                (n for n in names if n.lower().endswith('.kml')), None)
            if kml_name is None:
                raise AppError(f'KMZ の中に KML ファイル(doc.kml)が見つかりません: {path}')
            kml = z.read(kml_name)
    except zipfile.BadZipFile:
        raise AppError(f'KMZ(ZIP 形式)として読み込めませんでした: {path}')

    try:
        root = ET.fromstring(kml)
    except ET.ParseError as e:
        raise AppError(f'KMZ の中の KML ファイルが壊れています: {e}')

    photos, skipped = [], []
    for pm in (el for el in root.iter() if local(el.tag) == 'Placemark'):
        name_el = child(pm, 'name')
        name = (name_el.text or '').strip() if name_el is not None else ''
        stamp = descendant(pm, 'TimeStamp')
        when = descendant(stamp, 'when') if stamp is not None else None
        time, fraction = parse_time(when.text if when is not None else '')
        point = descendant(pm, 'Point')
        coords = descendant(point, 'coordinates') if point is not None else None
        parts = (coords.text or '').split()[0].split(',') if coords is not None and (coords.text or '').strip() else []
        if time is None or len(parts) < 2:
            skipped.append(name or '(名前なし)')
            continue
        lon, lat = parts[0].strip(), parts[1].strip()
        try:
            if abs(float(lat)) > 90 or abs(float(lon)) > 180:
                raise ValueError
        except ValueError:
            skipped.append(name or '(名前なし)')
            continue
        photos.append(Photo(name, time, fraction, lat, lon))

    photos.sort(key=lambda p: p.time)
    return photos, skipped


# ---------------------------------------------------------------- GPX

def read_segments(text):
    """GPX のテキストから trkseg ごとの記録地点の並びを取り出す(位置を覚えておき、テキストのまま書き換える)"""
    def points_in(start, end):
        points = []
        for m in TRKPT_RE.finditer(text, start, end):
            tm = TRKPT_TIME_RE.search(m.group(0))
            time = parse_time(tm.group(1))[0] if tm else None
            points.append(TrackPoint(m.start(), m.end(), m.group(0), time))
        return points

    segments = [Segment(points_in(m.start(1), m.end(1))) for m in TRKSEG_RE.finditer(text)]
    segments = [s for s in segments if s.points]
    if not segments:
        # trkseg を持たない GPX への保険: 文書中の trkpt 全体を1本の記録とする
        points = points_in(0, len(text))
        if points:
            segments = [Segment(points)]
    return segments


def fraction_digits(segments):
    """GPX の時刻の小数点以下の桁数(最初に見つかった時刻に合わせる)"""
    for seg in segments:
        for p in seg.points:
            tm = TRKPT_TIME_RE.search(p.text)
            if tm:
                m = TIME_RE.match(tm.group(1))
                if m:
                    return len(m.group(7) or '')
    return DEFAULT_FRACTION_DIGITS


def choose_segment(segments, time):
    """撮影日時を含む記録。どれにも含まれなければ、日時が最も近い記録"""
    best, best_gap = None, None
    for seg in segments:
        start, end = seg.time_range()
        if start is None:
            continue
        if start <= time <= end:
            return seg
        gap = (start - time) if time < start else (time - end)
        if best_gap is None or gap < best_gap:
            best, best_gap = seg, gap
    return best or segments[-1]


def escape(text):
    return text.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def line_start(text, pos):
    return text.rfind('\n', 0, pos) + 1


def overwrite_point(point_text, photo):
    """記録地点の行の緯度・経度・名前を写真のもので上書きする(時刻などそれ以外はそのまま)"""
    new = re.sub(r'(\blat\s*=\s*")[^"]*(")', lambda m: m.group(1) + photo.lat + m.group(2), point_text, count=1)
    new = re.sub(r'(\blon\s*=\s*")[^"]*(")', lambda m: m.group(1) + photo.lon + m.group(2), new, count=1)
    name_tag = f'<name>{escape(photo.name)}</name>'
    if TRKPT_NAME_RE.search(new):
        new = TRKPT_NAME_RE.sub(lambda m: name_tag, new, count=1)
    else:
        new = new.replace('</time>', '</time>' + name_tag, 1)
    return new


def add_photos(text, photos):
    """GPX のテキストに写真を書き込み、(新しいテキスト, 結果の一覧) を返す"""
    segments = read_segments(text)
    if not segments:
        raise AppError('GPX の中に移動経路の記録地点(trkpt)が見つかりません。')
    digits = fraction_digits(segments)
    newline = '\r\n' if '\r\n' in text else '\n'

    # 同じ撮影日時の写真が複数あれば、KMZ で後のものを使う
    by_time = {}
    for photo in photos:
        by_time[photo.time] = photo
    if len(by_time) < len(photos):
        print(f'注意: 撮影日時が同じ写真が {len(photos) - len(by_time)} 枚あります。後の写真の名前・位置を使います。')

    replaces = {}   # trkpt の開始位置 → (TrackPoint, 新しい行の中身)
    inserts = {}    # 挿入する位置 → [(撮影日時, 挿入する文字列)]
    results = []
    for time in sorted(by_time):
        photo = by_time[time]
        seg = choose_segment(segments, time)
        same = next((p for p in seg.points if p.time == time), None) or next(
            (p for s in segments for p in s.points if p.time == time), None)
        time_text = format_time(photo, digits)
        if same is not None:
            base = replaces.get(same.start, (same, same.text))[1]
            replaces[same.start] = (same, overwrite_point(base, photo))
            results.append(('上書き', time_text, photo.name))
            continue

        line = (f'<trkpt lat="{photo.lat}" lon="{photo.lon}"><time>{time_text}</time>'
                f'<name>{escape(photo.name)}</name></trkpt>')
        after = next((p for p in seg.points if p.time is not None and p.time > time), None)
        if after is not None:
            # 後ろの記録地点の行の頭に、同じ字下げで1行入れる
            pos = line_start(text, after.start)
            indent = text[pos:after.start]
            if indent.strip():          # 同じ行に他の要素があるとき(1行に詰めた GPX)は直前に入れる
                pos, piece = after.start, line
            else:
                piece = indent + line + newline
        else:
            # 記録の最後の記録地点の後ろに入れる
            last = seg.points[-1]
            indent = text[line_start(text, last.start):last.start]
            pos = last.end
            piece = newline + (indent if not indent.strip() else '') + line
        inserts.setdefault(pos, []).append((time, piece))
        results.append(('追加', time_text, photo.name))

    # 後ろの位置から順に書き換える(前の位置がずれないように)
    edits = [(p.start, p.end, new) for p, new in replaces.values()]
    edits += [(pos, pos, ''.join(piece for _, piece in sorted(items, key=lambda x: x[0])))
              for pos, items in inserts.items()]
    for start, end, new in sorted(edits, key=lambda e: (e[0], e[1]), reverse=True):
        text = text[:start] + new + text[end:]
    return text, results


# ---------------------------------------------------------------- 実行

def find_files(folder, name):
    folder = Path(folder.strip().strip('"'))
    if not folder.is_dir():
        raise AppError(f'フォルダが見つかりません: {folder}')
    stem = name.strip().strip('"')
    if stem.lower().endswith(('.gpx', '.kmz')):
        stem = stem[:-4]
    gpx, kmz = folder / f'{stem}.gpx', folder / f'{stem}.kmz'
    missing = [p.name for p in (gpx, kmz) if not p.is_file()]
    if missing:
        found = sorted(p.name for p in folder.iterdir() if p.suffix.lower() in ('.gpx', '.kmz'))
        raise AppError(f'ファイルが見つかりません: {", ".join(missing)}\n'
                       f'フォルダにある GPX・KMZ: {", ".join(found) or "なし"}')
    return gpx, kmz


def run(folder, name):
    gpx_path, kmz_path = find_files(folder, name)
    print(f'GPX: {gpx_path}')
    print(f'KMZ: {kmz_path}')

    photos, skipped = read_kmz(kmz_path)
    for s in skipped:
        print(f'注意: 撮影日時または位置が無いため飛ばしました: {s}')
    if not photos:
        raise AppError('KMZ の中に、撮影日時と位置を持つ写真がありません。')

    raw = gpx_path.read_bytes()
    bom = raw.startswith(b'\xef\xbb\xbf')
    try:
        text = raw.decode('utf-8-sig')
    except UnicodeDecodeError:
        raise AppError('GPX を UTF-8 として読み込めませんでした。')

    new_text, results = add_photos(text, photos)

    # 書き換えた結果が XML として読めることを確かめてから保存する
    try:
        ET.fromstring(new_text.encode('utf-8'))
    except ET.ParseError as e:
        raise AppError(f'書き換えた GPX が XML として正しくないため、保存しませんでした: {e}')

    if new_text != text:
        gpx_path.write_bytes((b'\xef\xbb\xbf' if bom else b'') + new_text.encode('utf-8'))

    for kind, time_text, photo_name in results:
        print(f'  {kind}  {time_text}  {photo_name}')
    added = sum(1 for r in results if r[0] == '追加')
    print(f'写真 {len(results)} 枚: 追加 {added} 行、上書き {len(results) - added} 行'
          + ('' if new_text != text else '(内容に変わりがないため、保存していません)'))


def main(argv):
    if len(argv) >= 3:
        folder, name = argv[1], argv[2]
    elif len(argv) == 2:
        folder, name = argv[1], input('ファイル名(拡張子なし): ')
    else:
        folder = input('フォルダ: ')
        name = input('ファイル名(拡張子なし): ')
    try:
        run(folder, name)
    except AppError as e:
        print(f'エラー: {e}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
