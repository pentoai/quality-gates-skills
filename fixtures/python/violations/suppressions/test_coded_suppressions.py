class Box:
    pass


def parse_or_zero(text: str) -> int:
    try:
        return int(text)
    except:  # noqa: E722  fixture: proves a coded, explained noqa commits
        return 0


def test_coded_suppressions_commit() -> None:
    box = Box()
    box.label = "x"  # type: ignore[attr-defined]
    assert box.label == "x"  # type: ignore[attr-defined]
    assert parse_or_zero("x") == 0
