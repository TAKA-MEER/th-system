"""test_robot_screen_messages.py — 機体から画面へ届く文の言葉（D150・D151）。

画面には「配電盤」「盤」と書かず「地点」と書き、内部の id（`panel_1`・`home`）はどこにも
出さない（Spec-webui.md §6.1・§8.1）。画面の文は WebUI が持つが、機体のノードがサービスの
`message` などで返した文は、そのまま画面に出る。

## 何を「画面へ出る文」とみなすか

対象を 1 つずつ列挙すると足し忘れるので、逆にする。**th_ws/src の Python・C++ の文字列
リテラルのうち、日本語を含むものは全部「画面へ出る文」とみなす。**外すのは次だけ:

- docstring（値を使わない式の文字列）とコメント
- ログの呼び出しの引数（`get_logger().info(...)`・`print(...)`・`RCLCPP_*(...)`）
- `th_testing`（試験）、`launch/`（起動の説明と端末の出力）
- 画面に届かない旧設計のノード（`_OLD_NODES`）

ログでも画面でもない日本語の文字列を足して落ちた場合は、その文も「地点」で書く。

id は、th_onsite（ピンを扱うパッケージ）の日本語の文に、ピンの id が入る変数を
埋め込んでいないかを見る（`_PIN_ID_EXPR`）。
"""

import ast
import os
import re

import pytest

_SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')

_JA = re.compile(r'[ぁ-んァ-ヶ一-龠]')
_BANNED = re.compile(r'盤|panel_|\bhome\b')
_PIN_ID_EXPR = re.compile(
    r"\b(pin_id|panel_id|pid)\b|\brequest\.id\b|\[['\"]id['\"]\]|get\(['\"]id['\"]")
_LOG_CALLS = {'debug', 'info', 'warn', 'warning', 'error', 'fatal', 'print'}
_OLD_NODES = {'th_planning/scripts/panel_navigator.py'}


def _sources(suffixes):
    for root, dirs, files in os.walk(_SRC):
        rel_dir = os.path.relpath(root, _SRC).replace(os.sep, '/')
        dirs[:] = [d for d in dirs
                   if d not in ('test', 'launch', '__pycache__')
                   and not (rel_dir == '.' and d == 'th_testing')]
        for name in files:
            if name.endswith(suffixes):
                path = os.path.join(root, name)
                rel = os.path.relpath(path, _SRC).replace(os.sep, '/')
                if rel not in _OLD_NODES:
                    yield rel, path


def _py_strings(text):
    """日本語の文字列ごとに (行, 文, 埋め込んだ式) を返す。"""
    tree = ast.parse(text)
    skip = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant):
            skip.add(id(node.value))
        if isinstance(node, ast.Call):
            fn = node.func
            name = fn.attr if isinstance(fn, ast.Attribute) else getattr(fn, 'id', '')
            if name in _LOG_CALLS:
                for arg in list(node.args) + [k.value for k in node.keywords]:
                    skip.update(id(n) for n in ast.walk(arg))
        if isinstance(node, ast.JoinedStr):
            skip.update(id(v) for v in node.values)
    for node in ast.walk(tree):
        if id(node) in skip:
            continue
        if isinstance(node, ast.JoinedStr):
            body = ''.join(v.value for v in node.values if isinstance(v, ast.Constant))
            exprs = [ast.unparse(v.value) for v in node.values
                     if isinstance(v, ast.FormattedValue)]
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            body, exprs = node.value, []
        else:
            continue
        if _JA.search(body):
            yield node.lineno, body, exprs


def _cpp_strings(text):
    """コメントとログの呼び出しを除いた、日本語の文字列ごとに (行, 文) を返す。"""
    token = re.compile(r'//[^\n]*|/\*.*?\*/|"(?:\\.|[^"\\\n])*"', re.S)
    log_spans = []
    for m in re.finditer(r'\b(RCLCPP_\w+|printf|Serial\.\w+)\s*\(', text):
        end = text.find(';', m.end())
        log_spans.append((m.start(), len(text) if end < 0 else end))
    for m in token.finditer(text):
        s = m.group(0)
        if not s.startswith('"') or not _JA.search(s):
            continue
        if any(a <= m.start() <= b for a, b in log_spans):
            continue
        yield text.count('\n', 0, m.start()) + 1, s[1:-1]


def _read(path):
    with open(path, encoding='utf-8', errors='replace') as f:
        return f.read()


def test_python_messages_use_the_screen_wording():
    bad, seen = [], 0
    for rel, path in _sources(('.py',)):
        for line, body, _ in _py_strings(_read(path)):
            seen += 1
            if _BANNED.search(body):
                bad.append(f'{rel}:{line}: {body!r}')
    assert seen > 100, f'走査できていない（{seen} 件）'
    assert not bad, '画面へ出る文に「盤」か内部の id がある:\n' + '\n'.join(bad)


def test_cpp_messages_use_the_screen_wording():
    bad, files = [], 0
    for rel, path in _sources(('.cpp', '.hpp', '.h')):
        files += 1
        for line, body in _cpp_strings(_read(path)):
            if _BANNED.search(body):
                bad.append(f'{rel}:{line}: {body!r}')
    assert files > 5, f'走査できていない（{files} 本）'
    assert not bad, '画面へ出る文に「盤」か内部の id がある:\n' + '\n'.join(bad)


def test_onsite_messages_do_not_embed_pin_ids():
    bad = []
    for rel, path in _sources(('.py',)):
        if not rel.startswith('th_onsite/'):
            continue
        for line, body, exprs in _py_strings(_read(path)):
            hit = [e for e in exprs if _PIN_ID_EXPR.search(e)]
            if hit:
                bad.append(f'{rel}:{line}: {body!r} <- {hit}')
    assert not bad, '画面へ出る文にピンの id を埋め込んでいる:\n' + '\n'.join(bad)


@pytest.mark.parametrize('src, expected', [
    ('r.message = "配電盤の順番"', True),
    ('r.message = f"ピン {x} を配電盤へ"', True),
    ('self.get_logger().warn("着いた配電盤の記録")', False),
    ('def f():\n    """配電盤の説明。"""', False),
])
def test_the_scanner_itself(src, expected):
    assert any(_BANNED.search(b) for _, b, _ in _py_strings(src)) is expected
