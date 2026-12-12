import pytest


def test_pass():
    assert 2 + 2 == 4


def test_fail():
    assert 2 + 2 == 5


@pytest.mark.skip(reason="synthetic source skip")
def test_skip():
    pass


@pytest.mark.xfail(reason="synthetic expected failure", strict=True)
def test_xfail():
    assert False


@pytest.fixture
def broken_setup():
    raise RuntimeError("synthetic setup error")


def test_setup_error(broken_setup):
    pass


@pytest.mark.parametrize(
    "number",
    [
        pytest.param(1, id="runs"),
        pytest.param(2, marks=pytest.mark.skip(reason="synthetic case skip"), id="skips"),
    ],
)
def test_parameter(number):
    assert number > 0


class TestGroup:
    def test_class(self):
        assert True

    class TestNested:
        def test_nested(self):
            assert True


@pytest.mark.integration
def test_integration():
    assert True
