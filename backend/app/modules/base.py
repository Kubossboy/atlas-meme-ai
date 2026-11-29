from pydantic import BaseModel


class ModuleStatus(BaseModel):
    id: str
    name: str
    status: str
    detail: str


class NotImplementedModule:
    def __init__(self, module_id: str, name: str) -> None:
        self.id = module_id
        self.name = name

    async def status(self) -> ModuleStatus:
        return ModuleStatus(
            id=self.id,
            name=self.name,
            status="unavailable",
            detail="not implemented/unavailable",
        )
