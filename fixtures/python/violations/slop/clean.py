def parse(raw: str) -> int:
    try:
        return int(raw)
    except ValueError:
        # Input comes from a form field, so a non-number means "not provided".
        return 0


def first(values: list[int]) -> int:
    if not values:
        raise ValueError("values must not be empty")
    return values[0]
