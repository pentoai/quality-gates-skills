import pytest

from demo_app.core import greet


@pytest.mark.skip(reason="shouting is not built yet, tracked in #42")
def test_greet_shouts() -> None:
    assert greet("Ada") == "HELLO, ADA!"
