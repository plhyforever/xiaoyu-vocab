import base64
import ctypes
import ctypes.wintypes as wt
import json
import subprocess
import sys
import urllib.error
import urllib.request


class C(ctypes.Structure):
    _fields_ = [
        ('Flags', wt.DWORD), ('Type', wt.DWORD), ('TargetName', wt.LPWSTR),
        ('Comment', wt.LPWSTR), ('LastWritten', wt.FILETIME),
        ('CredentialBlobSize', wt.DWORD), ('CredentialBlob', ctypes.POINTER(ctypes.c_ubyte)),
        ('Persist', wt.DWORD), ('AttributeCount', wt.DWORD), ('Attributes', ctypes.c_void_p),
        ('TargetAlias', wt.LPWSTR), ('UserName', wt.LPWSTR)
    ]


def read_token():
    a = ctypes.WinDLL('advapi32')
    a.CredReadW.argtypes = [wt.LPCWSTR, wt.DWORD, wt.DWORD, ctypes.POINTER(ctypes.POINTER(C))]
    a.CredReadW.restype = wt.BOOL
    a.CredFree.argtypes = [ctypes.c_void_p]
    p = ctypes.POINTER(C)()
    if not a.CredReadW('GitHub - https://api.github.com/qyx20120309', 1, 0, ctypes.byref(p)):
        raise RuntimeError('no credential')
    c = p.contents
    tok = ctypes.string_at(c.CredentialBlob, c.CredentialBlobSize).decode('utf-8', 'ignore')
    a.CredFree(p)
    return tok


TOKEN = read_token()
REPO = 'plhyforever/xiaoyu-vocab'
API = 'https://api.github.com'
H = {'Authorization': 'Bearer ' + TOKEN, 'User-Agent': 'xiaoyu-vocab-build', 'Accept': 'application/vnd.github+json', 'Content-Type': 'application/json'}


def req(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(API + path, data=data, headers=H, method=method)
    try:
        with urllib.request.urlopen(r, timeout=40) as resp:
            raw = resp.read().decode()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        print('HTTP', e.code, method, path, e.read().decode('utf-8', 'replace')[:500])
        raise


def git(*args):
    return subprocess.check_output(['git'] + list(args), text=True, encoding='utf-8').strip()


def push_commit(base_commit, local_sha):
    files = git('diff-tree', '--no-commit-id', '--name-only', '-r', local_sha).splitlines()
    msg = git('log', '-1', '--format=%B', local_sha)
    base_tree = req('GET', '/repos/' + REPO + '/git/commits/' + base_commit)['tree']['sha']
    entries = []
    for f in files:
        if git('diff-tree', '--no-commit-id', '--name-status', '-r', local_sha, '--', f).startswith('D'):
            entries.append({'path': f, 'mode': '100644', 'type': 'blob', 'sha': None})
            continue
        with open(f, 'rb') as fh:
            content = base64.b64encode(fh.read()).decode()
        blob = req('POST', '/repos/' + REPO + '/git/blobs', {'content': content, 'encoding': 'base64'})
        entries.append({'path': f, 'mode': '100644', 'type': 'blob', 'sha': blob['sha']})
    tree = req('POST', '/repos/' + REPO + '/git/trees', {'base_tree': base_tree, 'tree': entries})
    commit = req('POST', '/repos/' + REPO + '/git/commits', {'message': msg, 'tree': tree['sha'], 'parents': [base_commit]})
    print('pushed', local_sha[:7], '->', commit['sha'][:10], '(' + str(len(files)) + ' files)')
    return commit['sha']


def main():
    remote_main = req('GET', '/repos/' + REPO + '/git/refs/heads/main')['object']['sha']
    print('remote main:', remote_main[:10])
    local_main = git('rev-parse', 'HEAD')
    chain = list(reversed(git('rev-list', remote_main + '..' + local_main).splitlines()))
    print('to push:', chain)
    sha = remote_main
    for c in chain:
        sha = push_commit(sha, c)
    req('PATCH', '/repos/' + REPO + '/git/refs/heads/main', {'sha': sha, 'force': False})
    print('main updated ->', sha[:10])

    tag = 'v1.4.2'
    try:
        req('POST', '/repos/' + REPO + '/git/refs', {'ref': 'refs/tags/' + tag, 'sha': sha})
        print('tag created:', tag)
    except urllib.error.HTTPError as e:
        if e.code != 422:
            raise
        print('tag exists')

    try:
        rel = req('POST', '/repos/' + REPO + '/releases', {
            'tag_name': tag,
            'name': '小鱼背单词 ' + tag,
            'body': 'v1.4.2 全量复查加固：导入 id 自增防碰撞、TSV 词性列不再误存为音标、识别失败可标「写对了」、词库「加载更多」局部刷新、浏览器语音 15 秒兜底收尾。\n\nAPK 由 GitHub Actions 自动构建并附到本 Release。',
            'target_commitish': 'main'
        })
        print('release:', rel.get('html_url'))
    except urllib.error.HTTPError as e:
        if e.code != 422:
            raise
        print('release exists')


main()
