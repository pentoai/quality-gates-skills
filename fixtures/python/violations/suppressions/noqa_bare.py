def parse_or_zero(text: str) -> int:
    try:
        return int(text)
    except:  # noqa
        return 0
