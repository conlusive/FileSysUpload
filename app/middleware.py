"""ASGI-проміжний шар, який обмежує розмір тіла запиту."""
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.errors import body_too_large, too_large


class UploadBodyLimitMiddleware:
    """Рахує байти тіла запиту під час приймання й обриває його на межі ліміту.

    POST /files має великий ліміт під файл, решта маршрутів приймає лише десятки кілобайтів.
    Starlette розбирає тіло ще до обробника, тому без цієї перевірки запит без
    Content-Length міг би заповнювати диск чи пам'ять без обмежень.
    """

    def __init__(self, app: ASGIApp, max_body_bytes: int, max_file_bytes: int, max_other_bytes: int) -> None:
        self.app = app
        self.max_body_bytes = max_body_bytes
        self.max_file_bytes = max_file_bytes
        self.max_other_bytes = max_other_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        upload = scope["method"] == "POST" and scope["path"] == "/files"
        limit = self.max_body_bytes if upload else self.max_other_bytes
        received = 0

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    raise too_large(self.max_file_bytes) if upload else body_too_large(limit)
            return message

        await self.app(scope, limited_receive, send)
