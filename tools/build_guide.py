# guide.md(교사 진행 멘트) → guide.html 변환
# 사용: python3 tools/build_guide.py
import re, datetime, pathlib, markdown
root = pathlib.Path(__file__).resolve().parent.parent
md = (root / "guide.md").read_text(encoding="utf-8")
lines = md.splitlines()
# 문서 맨 위 날짜·작성자 줄 제거
lines = [l for l in lines if not re.match(r"^\w{3} \d{1,2}, \d{4} · @", l)]
md = "\n".join(lines)
md = re.sub(r"\\$", "  ", md, flags=re.M)          # 줄 끝 \ → 줄바꿈
md = re.sub(r"\\([~*_#\-.!()\[\]])", r"\1", md)  # \~ 같은 이스케이프 정리
md = re.sub(r"(?<![(<])(https?://[^\s)]+)", r"<\1>", md)  # 주소 링크로
body = markdown.markdown(md, extensions=["tables"])
# 단어 퀴즈 표의 정답 칸(3번째 열)을 가림 처리
def mark(tbl):
    return re.sub(r"(<tr>\s*<td>.*?</td>\s*<td>.*?</td>\s*)<td>(.*?)</td>",
                  r'\1<td class="ans"><span>\2</span></td>', tbl, flags=re.S)
body = re.sub(r"<table>.*?</table>", lambda m: mark(m.group(0)), body, flags=re.S)
today = datetime.date.today().strftime("%Y.%m.%d")
tpl = (root / "tools" / "guide_template.html").read_text(encoding="utf-8")
(root / "guide.html").write_text(tpl.replace("{{BODY}}", body).replace("{{DATE}}", today), encoding="utf-8")
print("guide.html written")
