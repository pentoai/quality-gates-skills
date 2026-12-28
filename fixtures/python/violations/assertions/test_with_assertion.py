import pytest

from demo_app.core import greet


def test_greet_runs() -> None:
    assert greet("Ada").endswith("Ada!")


def test_int_refuses_a_name() -> None:
    with pytest.raises(ValueError, match="invalid literal"):
        int(greet("Ada"))
