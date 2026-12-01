import { pickAccount } from "../../src/ui";
import { buttons, mockDocument, shownText } from "../mocks";

describe("pickAccount", () => {
    it("offers each account and signs in to the one the user clicks", async () => {
        const root = mockDocument();
        const ui = { showIframe: jest.fn(), hideIframe: jest.fn() };
        Object.assign(window.selector, { ui });

        const picked = pickAccount(["a.testnet", "b.testnet", "c.testnet"]);

        expect(shownText(root)).toEqual([
            ["button", "a.testnet"],
            ["button", "b.testnet"],
            ["button", "c.testnet"],
        ]);
        expect(root.innerHTML).toContain("Your NEAR Auth key controls more than one account.");
        expect(ui.showIframe).toHaveBeenCalledTimes(1);

        buttons(root)[1].click();

        await expect(picked).resolves.toBe("b.testnet");
        expect(ui.hideIframe).toHaveBeenCalledTimes(1);
        expect(shownText(root)).toEqual([]);
    });
});
