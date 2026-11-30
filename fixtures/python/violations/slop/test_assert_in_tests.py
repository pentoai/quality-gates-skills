from demo_app.slop_clean import first


def test_first_returns_the_head() -> None:
    assert first([3, 4]) == 3
