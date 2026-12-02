"""共用的小工具（不依賴其他模組）。"""
import re


def clean_text(s, n=160):
    return re.sub(r"\s+", " ", str(s or "")).strip()[:n]
