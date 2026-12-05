import pytest

from demo_app.core import greet


@pytest.mark.skip
def test_greet_shouts() -> None:
    assert greet("Ada") == "HELLO, ADA!"
