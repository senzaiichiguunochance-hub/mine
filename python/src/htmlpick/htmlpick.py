"""新着記事チェッカー。

使い方:
    py htmlpick.py <基本URL> <作業ファイル名> <0:ブラウザ起動有 1:ブラウザ起動無>

基本URLのトップページから記事URL（archives/ または articles/ 配下の .html）を
集め、過去10週間の既読ログに無いものだけをブラウザで開く。
作業ファイル（<名前>_ThisURL.txt など）の形式は従来版と同じ。
"""

import os
import re
import sys
import time
import webbrowser
from datetime import date, datetime, timedelta
from urllib.parse import urldefrag, urljoin, urlparse

import requests
from bs4 import BeautifulSoup

# 1サイトで一度に開くタブの上限。超えた分は既読にせず、次回実行時に開く。
MAX_OPEN = 30
# ログを残す期間
LOG_KEEP_WEEKS = 10
# 接続5秒・読み取り15秒で諦める（1サイトで全体が止まらないように）
REQUEST_TIMEOUT = (5, 15)

HEADERS = {
    # 一部サイトでは User-Agent が無いと HTML を返さないため、ブラウザ相当のヘッダを付与する
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "ja,en;q=0.8",
}

USAGE = (
    "使い方: py htmlpick.py <基本URL> <作業ファイル名> "
    "<0:ブラウザ起動有 1:ブラウザ起動無>"
)


# ---------------------------------------------------------------------------
# ファイル入出力
# ---------------------------------------------------------------------------
def read_lines(path):
    """テキストファイルを1行ずつのリストで返す。無ければ空リスト。

    前後の空白とBOMを取り除くので、除外文字列ファイルを手編集しても効く。
    """
    if not os.path.exists(path):
        return []
    with open(path, "r", encoding="utf-8-sig") as f:
        return [line.strip() for line in f if line.strip()]


def write_lines(path, lines, mode="w"):
    """1行ずつ書き出す。新規書き込みは一時ファイル経由で置き換える。

    途中で落ちても元のファイルが壊れない（ログ全損の防止）。
    """
    text = "".join(line + "\n" for line in lines)
    if mode == "a":
        with open(path, "a", encoding="utf-8") as f:
            f.write(text)
        return
    tmp_path = path + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(tmp_path, path)


# ---------------------------------------------------------------------------
# URL判定
# ---------------------------------------------------------------------------
def normalize_base_url(base_url):
    """基本URLのパス末尾に / を付ける（urljoinの相対解決に必要）。"""
    parsed = urlparse(base_url)
    path = parsed.path or "/"
    if not path.endswith("/"):
        path += "/"
    return parsed._replace(path=path).geturl()


def canonical_key(url):
    """既読比較用のキー。http/https・www有無・#以降の違いを同一記事とみなす。"""
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if host.startswith("www."):
        host = host[4:]
    return (host, parsed.path, parsed.query)


def is_article_url(url, base_url):
    """基本URL配下の archives/ または articles/ の .html かどうか。"""
    parsed = urlparse(url)
    base = urlparse(base_url)
    if parsed.scheme not in ("http", "https"):
        return False
    # 同じホスト（www有無は無視）で、基本URLのパス配下だけを対象にする。
    # livedoorのように同ホストに他ブログがある場合の誤検出を防ぐ。
    if canonical_key(url)[0] != canonical_key(base_url)[0]:
        return False
    base_path = base.path if base.path.endswith("/") else base.path + "/"
    path = parsed.path
    if not path.lower().endswith(".html"):
        return False
    return any(
        path.startswith(base_path + segment) for segment in ("archives/", "articles/")
    )


def extract_article_urls(html_content, base_url, exclude_strings):
    """トップページHTMLから記事URLを、ページに現れた順で重複なく集める。

    戻り値: (記事URLのリスト, 全aタグ文字列のリスト[デバッグ用OrgFile])
    """
    soup = BeautifulSoup(html_content, "html.parser")
    excludes = [s.lower() for s in exclude_strings if s]
    urls = []
    seen = set()
    org_lines = []
    for link in soup.find_all("a"):
        org_lines.append(str(link))
        href = link.get("href")
        if not href:
            continue
        # 相対URLを絶対URLにし、#以降を取り除く
        url = urldefrag(urljoin(base_url, href.strip()))[0]
        if not is_article_url(url, base_url):
            continue
        if any(exclude in url.lower() for exclude in excludes):
            continue
        key = canonical_key(url)
        if key in seen:
            continue
        seen.add(key)
        urls.append(url)
    return urls, org_lines


# ---------------------------------------------------------------------------
# ログ（10週間より古い分を削除）
# ---------------------------------------------------------------------------
def parse_log_date(line):
    """ログの日付行なら date を、そうでなければ None を返す。例外は出さない。"""
    if len(line) < 10:
        return None
    try:
        return datetime.strptime(line[:10], "%Y-%m-%d").date()
    except ValueError:
        return None


def prune_log(path, today=None):
    """10週間より古いブロックをログから消す。消すものが無ければ触らない。"""
    lines = read_lines(path)
    if not lines:
        return
    cutoff = (today or date.today()) - timedelta(weeks=LOG_KEEP_WEEKS)
    kept = []
    keeping = False
    for line in lines:
        log_date = parse_log_date(line)
        if log_date is not None:
            keeping = log_date >= cutoff
        if keeping:
            kept.append(line)
    if kept != lines:
        write_lines(path, kept)


# ---------------------------------------------------------------------------
# メイン処理
# ---------------------------------------------------------------------------
def parse_args(argv):
    """引数を検証して (基本URL, 作業ファイル名, ブラウザ起動するか) を返す。

    不正なら ValueError。
    """
    if len(argv) != 4:
        raise ValueError(USAGE)
    base_url, file_name, browser_start = argv[1], argv[2], argv[3]
    parsed = urlparse(base_url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError(f"基本URLが不正です: {base_url}")
    if not file_name or re.search(r'[<>:"/\\|?*]', file_name):
        raise ValueError(f"作業ファイル名が不正です: {file_name}")
    if browser_start not in ("0", "1"):
        raise ValueError("第3引数は 0（ブラウザ起動有）か 1（無）です")
    return normalize_base_url(base_url), file_name, browser_start == "0"


def run(base_url, file_name, open_browser):
    this_file = file_name + "_ThisURL.txt"
    log_file = file_name + "_LogURL.txt"
    open_file = file_name + "_OpenURL.txt"
    exclude_file = file_name + "_ExcludeString.txt"
    org_file = file_name + "_OrgFile.txt"

    exclude_strings = read_lines(exclude_file)

    # HTML取得。失敗したら作業ファイルには一切触れずに終了する
    # （「新着0件」と区別がつかなくなるのを防ぐ）。
    try:
        response = requests.get(
            base_url, headers=HEADERS, timeout=REQUEST_TIMEOUT
        )
        response.raise_for_status()
    except requests.RequestException as e:
        print(f"[{file_name}] 取得失敗: {e}", file=sys.stderr)
        return 1

    # リダイレクトでドメインやhttp/httpsが変わっても拾えるよう、
    # 最終URLのスキーム・ホストと元のパスで判定する。
    final = urlparse(getattr(response, "url", "") or base_url)
    base_path = urlparse(base_url).path
    effective_base = normalize_base_url(
        final._replace(path=base_path, query="", fragment="").geturl()
    )
    this_urls, org_lines = extract_article_urls(
        response.content, effective_base, exclude_strings
    )
    write_lines(org_file, org_lines)
    # 従来どおり、除外文字列とログのファイルは無ければ空で作っておく
    for path in (exclude_file, log_file):
        if not os.path.exists(path):
            write_lines(path, [])

    now_line = str(datetime.now())
    write_lines(this_file, [now_line] + this_urls)

    # 既読ログとの差分（http/https等の表記違いは同一とみなす）
    read_keys = {canonical_key(line) for line in read_lines(log_file)}
    new_urls = [url for url in this_urls if canonical_key(url) not in read_keys]
    write_lines(open_file, [now_line] + new_urls)

    if open_browser:
        to_open = new_urls[:MAX_OPEN]
        opened = []
        for url in to_open:
            if webbrowser.open(url):
                opened.append(url)
            else:
                print(f"[{file_name}] ブラウザ起動失敗: {url}", file=sys.stderr)
            time.sleep(0.2)  # 一気に開くとタブを取りこぼすブラウザ対策
        # 開けた分だけ既読にする。開けなかった分・上限超過分は次回に回す。
        done_urls = opened
        failed = len(to_open) - len(opened)
        remaining = len(new_urls) - len(to_open)
        if remaining > 0:
            print(
                f"[{file_name}] 新着{len(new_urls)}件中{len(opened)}件を開きました。"
                f"残り{remaining}件は次回実行時に開きます。"
            )
        else:
            print(f"[{file_name}] 新着{len(new_urls)}件を開きました。")
    else:
        # ブラウザ起動無のときは従来どおり全件を既読として記録する（初期登録用）
        done_urls = new_urls
        failed = 0
        print(f"[{file_name}] 新着{len(new_urls)}件を記録しました（ブラウザ起動無）。")

    if done_urls:
        write_lines(log_file, [now_line] + done_urls, mode="a")
    prune_log(log_file)

    return 1 if failed else 0


def main(argv=None):
    try:
        base_url, file_name, open_browser = parse_args(
            sys.argv if argv is None else argv
        )
    except ValueError as e:
        print(e, file=sys.stderr)
        return 2
    print(f"基本URL={base_url} 作業ファイル名={file_name} "
          f"ブラウザ起動={'有' if open_browser else '無'}")
    return run(base_url, file_name, open_browser)


if __name__ == "__main__":
    sys.exit(main())
