"""表情代號與 Gemini 回覆的解析（把回覆轉成網頁要的格式）。"""
import re


# ================= 表情 =================
# 表情本身在網頁的 FACE_DEFS 裡定義（會疊在待機動作之上）。這裡只列出允許的代號，AI 亂寫的會退回 f01。
VALID_EXPRESSIONS = {"f01", "f02", "f03", "f04", "smile", "happy", "excited", "curious", "surprised",
                     "thinking", "smug", "pout", "shy", "sad", "worried", "resigned", "wink"}

# ================= Gemini 呼叫與回覆解析 =================
def response_text(response):
    try:
        return (response.text or "").strip()
    except Exception:
        return ""

def parse_reply(raw_response_text):
    pattern = r'\[EXPR:([A-Za-z0-9_]+)\]\s*日文[：:](.*?)\s*中文[：:](.*?)(?=\[EXPR:[A-Za-z0-9_]+\]|$)'
    matches = re.findall(pattern, raw_response_text, re.DOTALL)

    queue_data = []
    display_html_parts = []

    if matches:
        for match in matches:
            expr = match[0] if match[0] in VALID_EXPRESSIONS else "f01"
            jp_text = match[1].strip()
            zh_text = match[2].strip()

            display_html_parts.append(f"<div class='script-block'><span class='zh-trans'>{zh_text}</span><span class='jp-text'>{jp_text}</span></div>")

            clean_text = jp_text.replace("……", "。").replace("...", "。").replace("〜", "ー")
            raw_chunks = re.split(r'([。！？…\n]+)', clean_text)

            sentences = []
            for i in range(0, len(raw_chunks) - 1, 2):
                sentence = raw_chunks[i] + raw_chunks[i+1]
                if sentence.strip():
                    sentences.append(sentence.strip())
            if len(raw_chunks) % 2 != 0 and raw_chunks[-1].strip():
                sentences.append(raw_chunks[-1].strip())

            valid_sentences = [s for s in sentences if re.sub(r'[。！？…\n\s\.,、]', '', s)]
            if not valid_sentences:
                valid_sentences = [clean_text]

            queue_data.append({"expression": expr, "sentences": valid_sentences})
    else:
        clean_text = re.sub(r'\[EXPR:[A-Za-z0-9_]+\]', '', raw_response_text).strip()
        display_html_parts.append(clean_text)
        queue_data.append({"expression": "f01", "sentences": [clean_text]})

    return "".join(display_html_parts), queue_data
