import { createMock, MethodMock } from "@shared/test";
import { ManagementClient } from "auth0";

export const ClientsMock = createMock<Pick<ManagementClient["clients"], "create" | "update">>({
    create: new MethodMock("mockResolvedValue"),
    update: new MethodMock("mockResolvedValue"),
});
