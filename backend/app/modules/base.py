from pydantic import BaseModel


class ModuleStatus(BaseModel):
    id: str
    status: str
    detail: str


class NotImplementedModule:
    def __init__(self, module_id: str) -> None:
        self.id = module_id

    async def status(self) -> ModuleStatus:
        return ModuleStatus(
            id=self.id,
            status="unavailable",
            detail="not implemented/unavailable",
        )
