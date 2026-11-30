def parse(raw: str) -> int:
    try:
        return int(raw)
    except Exception:
        return 0
