# Protect device deletion in the shared client

Needed for the next integration and C4 deletion. The version 1.1 client classifies every method on `/device` as public. DELETE therefore skips the bearer token even when `getToken` is provided. Please restrict the exception to POST device creation and POST refresh, alongside public GET receipt polling.

Keep `deleteDevice(body: DeleteDeviceRequest): Promise<DeleteDeviceResponse>` unchanged. Example request is `DELETE /v1/device` with `Authorization: Bearer <device token>` and body `{"receiptId":"00112233445566778899aabbccddeeff"}`. A's session adapter supplies the header when missing. Please test the raw shared client with a fetch spy.

The app also adds web-only dependencies. Please regenerate the root pnpm lockfile at integration per the ownership policy.
