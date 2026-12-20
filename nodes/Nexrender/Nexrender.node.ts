import type { IExecuteFunctions, INodeExecutionData, INodeType, INodeTypeDescription } from 'n8n-workflow';
import { NodeConnectionType, NodeOperationError, sleep } from 'n8n-workflow';
import { nexrenderFields, nexrenderOperations } from './NexrenderDescription';

export class Nexrender implements INodeType {
    description: INodeTypeDescription = {
        displayName: 'Nexrender',
        name: 'nexrender',
        icon: 'file:icon.svg',
        group: ['transform'],
        version: 1,
        subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
        description: 'Interact with Nexrender Cloud API',
        defaults: {
            name: 'Nexrender',
        },
        inputs: [NodeConnectionType.Main],
        outputs: [NodeConnectionType.Main],
        usableAsTool: true,
        credentials: [
            {
                name: 'nexrenderApi',
                required: true,
            },
        ],

        properties: [
            ...nexrenderOperations,
            ...nexrenderFields,
        ],
    };

    async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
        const items = this.getInputData();
        const results: INodeExecutionData[] = [];

        const scriptingErrors = new Set([
            'SCRIPTING_DISABLED', 'SCRIPT_INTEGRITY', 'INVALID_SCRIPT',
            'SCRIPTING_UNSUPPORTED', 'SCRIPTING_POLICY_CHANGED', 'SCRIPTING_UNAVAILABLE',
            'LOTTIE_RENDER_DISABLED', 'LOTTIE_RENDER_UNAVAILABLE',
        ]);
        // Extract a concise API error message, preferring a returned `error` field when present
        const getApiError = (err: unknown): { error: string; errorCode?: string } => {
            const e: any = err as any;
            const safeParse = (s: string) => {
                try { return JSON.parse(s); } catch { return undefined; }
            };
            const fromBody = (obj: unknown) => {
                if (obj && typeof obj === 'object') {
                    const msg = (obj as any).error || (obj as any).message || (obj as any).detail;
                    if (typeof msg === 'string' && msg.trim().length) return msg;
                    if (scriptingErrors.has((obj as any).errorCode)) return undefined;
                    try { return JSON.stringify(obj); } catch { /* noop */ }
                }
                return undefined;
            };

            const status = e?.statusCode ?? e?.status ?? e?.response?.status ?? e?.cause?.response?.status;
            const bodies = [
                e?.response?.data,
                e?.response?.body,
                e?.error,
                e?.cause?.response?.data,
                e?.cause?.response?.body,
            ].map(body => typeof body === 'string' ? safeParse(body) ?? { message: body } : body);
            let msg = bodies.map(fromBody).find((m) => typeof m === 'string');
            if (!msg) msg = e?.message || 'Request failed';
            const error = status ? `HTTP ${status}: ${msg}` : String(msg);
            // Expose only the server's identifier, without the request or transport details.
            const errorCode = bodies.map(body => body?.errorCode)
                .find(code => scriptingErrors.has(code));
            return errorCode ? { error, errorCode } : { error };
        };

        const parseBodyParameter = (bodyParam: unknown) =>
            typeof bodyParam === 'string' ? JSON.parse(bodyParam) : bodyParam;

        // v2 responses report manually cancelled jobs as `manually_cancelled`
        const terminalJobStatuses = ['finished', 'error', 'manually_cancelled'];

        for (let i = 0; i < items.length; i++) {
            const resource = this.getNodeParameter('resource', i) as string;
            const operation = this.getNodeParameter('operation', i) as string;
            const creds = (await this.getCredentials('nexrenderApi')) as { domain?: string } | null;
            const baseURL = ((creds?.domain as string) || 'https://api.nexrender.com/api/v2').replace(/\/+$/, '');
            const apiBaseURL = baseURL.replace(/\/v2$/, '');


            try {
                if (resource === 'job' && operation === 'getScriptingCapabilities') {
                    const backend = this.getNodeParameter('scriptingBackend', i) as string;
                    if (backend !== 'ae' && backend !== 'lottie') {
                        throw new NodeOperationError(this.getNode(), 'Choose After Effects or Lottie', { itemIndex: i });
                    }
                    const body = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                        method: 'GET', url: '/scripting/capabilities', baseURL, qs: { backend },
                        json: true, headers: { Accept: 'application/json' },
                    });
                    results.push({ json: body, pairedItem: { item: i } });
                    continue;
                }

                if (resource === 'job' && operation === 'get') {
                    const jobId = this.getNodeParameter('jobId', i) as string;
                    const waitUntilDone = this.getNodeParameter('waitUntilDone', i, false) as boolean;

                    if (!waitUntilDone) {
                        // Single GET passthrough using credentials
                        const body = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'GET',
                            url: `/jobs/${jobId}`,
                            baseURL,
                            headers: { Accept: 'application/json' },
                            json: true,
                        });
                            results.push({ json: body, pairedItem: { item: i } });
                        continue;
                    }

                    const pollIntervalSeconds = this.getNodeParameter('pollIntervalSeconds', i, 5) as number;
                    const timeoutMinutes = this.getNodeParameter('timeoutMinutes', i, 30) as number;

                    const pollIntervalMs = Math.max(1, pollIntervalSeconds) * 1000;
                    const timeoutMs = Math.max(1, timeoutMinutes) * 60_000;
                    const deadline = Date.now() + timeoutMs;

                    let last: any = undefined;
                    // eslint-disable-next-line no-constant-condition
                    while (true) {
                        last = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'GET',
                            url: `/jobs/${jobId}`,
                            baseURL,
                            headers: { Accept: 'application/json' },
                            json: true,
                        });

                        const status = last?.status as string | undefined;
                        try {
                            (this as any).logger?.debug?.(
                                `[Nexrender] item ${i}: polled job id=${jobId} status=${status ?? 'unknown'}`,
                            );
                        } catch {}
                        if (status && terminalJobStatuses.includes(status)) break;

                        if (Date.now() > deadline) {
                            throw new NodeOperationError(this.getNode(), `Timed out waiting for job ${jobId} after ${timeoutMinutes} minutes`, { itemIndex: i });
                        }

                        await sleep(pollIntervalMs);
                    }

                        results.push({ json: last, pairedItem: { item: i } });
                    continue;
                }

                if (resource === 'job' && operation === 'getLogs') {
                    const jobId = this.getNodeParameter('jobId', i) as string;
                    const logs = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                        method: 'GET',
                        url: `/jobs/${jobId}/logs`,
                        baseURL,
                        headers: { Accept: 'text/plain' },
                        json: false,
                    });
                    results.push({ json: { jobId, logs: String(logs) }, pairedItem: { item: i } });
                    continue;
                }

                // Handle all other operations explicitly
                if (resource === 'job' && operation === 'create') {
                    const bodyParam = this.getNodeParameter('body', i) as unknown;
                    const payload = parseBodyParameter(bodyParam);
                    const body = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                        method: 'POST',
                        url: '/jobs',
                        baseURL,
                        json: true,
                        body: payload,
                        headers: { Accept: 'application/json' },
                    });
                        results.push({ json: body, pairedItem: { item: i } });
                    continue;
                }

                if (resource === 'job' && operation === 'cancel') {
                    const jobId = this.getNodeParameter('jobId', i) as string;
                    const body = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                        method: 'PATCH',
                        url: `/jobs/${jobId}/cancel`,
                        baseURL,
                        json: true,
                        headers: { Accept: 'application/json' },
                    });
                        results.push({ json: body, pairedItem: { item: i } });
                    continue;
                }

                if (resource === 'job' && operation === 'cancelMany') {
                    const bodyParam = this.getNodeParameter('body', i) as unknown;
                    const payload = parseBodyParameter(bodyParam);
                    const body = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                        method: 'POST',
                        url: '/jobs/cancel',
                        baseURL,
                        json: true,
                        body: payload,
                        headers: { Accept: 'application/json' },
                    });
                        results.push({ json: body, pairedItem: { item: i } });
                    continue;
                }

                if (resource === 'job' && operation === 'join') {
                    const bodyParam = this.getNodeParameter('body', i) as unknown;
                    const payload = parseBodyParameter(bodyParam);
                    const body = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                        method: 'POST',
                        url: '/jobs/join',
                        baseURL,
                        json: true,
                        body: payload,
                        headers: { Accept: 'application/json' },
                    });
                        results.push({ json: body, pairedItem: { item: i } });
                    continue;
                }

                if (resource === 'job' && operation === 'list') {
                    const qp = (this.getNodeParameter('query', i, {}) as any)?.keyvalue ?? [];
                    const qs: Record<string, string> = {};
                    for (const kv of qp) if (kv.key) qs[kv.key] = kv.value ?? '';
                    const body = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                        method: 'GET',
                        url: '/jobs',
                        baseURL,
                        qs,
                        json: true,
                        headers: { Accept: 'application/json' },
                    });
                        results.push({ json: body, pairedItem: { item: i } });
                    continue;
                }

                if (resource === 'template') {
                    if (operation === 'create') {
                        const bodyParam = this.getNodeParameter('body', i) as unknown;
                        const payload = parseBodyParameter(bodyParam);
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'POST',
                            url: '/templates',
                            baseURL,
                            json: true,
                            body: payload,
                            headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp, pairedItem: { item: i } });
                        continue;
                    }
                    if (operation === 'list') {
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'GET', url: '/templates', baseURL, json: true, headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp, pairedItem: { item: i } });
                        continue;
                    }
                    if (operation === 'listMetadata') {
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'GET', url: '/v3/templates', baseURL: apiBaseURL, json: true, headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp, pairedItem: { item: i } });
                        continue;
                    }
                    const templateId = this.getNodeParameter('templateId', i, '') as string;
                    if (operation === 'get') {
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'GET', url: `/templates/${templateId}`, baseURL, json: true, headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp, pairedItem: { item: i } });
                        continue;
                    }
                    if (operation === 'getMetadata') {
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'GET', url: `/v3/templates/${templateId}`, baseURL: apiBaseURL, json: true, headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp, pairedItem: { item: i } });
                        continue;
                    }
                    if (operation === 'delete') {
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'DELETE', url: `/templates/${templateId}`, baseURL, json: true, headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp ?? { success: true }, pairedItem: { item: i } });
                        continue;
                    }
                    if (operation === 'update') {
                        const bodyParam = this.getNodeParameter('body', i) as unknown;
                        const payload = parseBodyParameter(bodyParam);
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'PATCH', url: `/templates/${templateId}`, baseURL, json: true, body: payload, headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp, pairedItem: { item: i } });
                        continue;
                    }
                    if (operation === 'getDownloadUrl') {
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'GET', url: `/templates/${templateId}/download`, baseURL, json: true, headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp, pairedItem: { item: i } });
                        continue;
                    }
                    if (operation === 'getUploadUrl') {
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'PUT', url: `/templates/${templateId}/upload`, baseURL, json: true, headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp, pairedItem: { item: i } });
                        continue;
                    }
                    if (operation === 'listCompositions' || operation === 'listLayers') {
                        const limit = this.getNodeParameter('limit', i, 50) as number;
                        const offset = this.getNodeParameter('offset', i, 0) as number;
                        const subresource = operation === 'listCompositions' ? 'compositions' : 'layers';
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'GET',
                            url: `/v3/templates/${templateId}/${subresource}`,
                            baseURL: apiBaseURL,
                            qs: { limit, offset },
                            json: true,
                            headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp, pairedItem: { item: i } });
                        continue;
                    }
                }

                if (resource === 'batch') {
                    if (operation === 'create') {
                        const bodyParam = this.getNodeParameter('body', i) as unknown;
                        const payload = { ...parseBodyParameter(bodyParam) };
                        const options = this.getNodeParameter('batchOptions', i, {}) as { batchId?: string; maxRetries?: number };
                        if (options.batchId?.trim()) payload.batchId = options.batchId.trim();
                        const maxRetries = Math.max(0, options.maxRetries ?? 3);

                        let attempt = 0;
                        // eslint-disable-next-line no-constant-condition
                        while (true) {
                            const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                                method: 'POST',
                                url: '/batches',
                                baseURL,
                                json: true,
                                body: payload,
                                headers: { Accept: 'application/json' },
                                returnFullResponse: true,
                                ignoreHttpStatusErrors: true,
                            });
                            const statusCode = resp.statusCode as number;
                            const respBody: any = typeof resp.body === 'string'
                                ? (() => { try { return JSON.parse(resp.body); } catch { return { error: resp.body }; } })()
                                : resp.body;

                            if (statusCode < 400) {
                                results.push({ json: respBody, pairedItem: { item: i } });
                                break;
                            }

                            // BATCH_RETRYABLE: some jobs were created before a temporary failure.
                            // Retrying with the same batchId creates only the missing jobs.
                            if (statusCode === 503 && respBody?.errorCode === 'BATCH_RETRYABLE' && respBody?.batchId && attempt < maxRetries) {
                                payload.batchId = respBody.batchId;
                                attempt++;
                                const retryAfter = parseInt(String(resp.headers?.['retry-after'] ?? ''), 10);
                                const waitSeconds = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 60) : 5;
                                try {
                                    (this as any).logger?.debug?.(
                                        `[Nexrender] item ${i}: batch ${respBody.batchId} retryable, retry ${attempt}/${maxRetries} in ${waitSeconds}s`,
                                    );
                                } catch {}
                                await sleep(waitSeconds * 1000);
                                continue;
                            }

                            const details = [respBody?.errorCode, respBody?.batchId && `batch ID ${respBody.batchId}`].filter(Boolean).join(', ');
                            const message = `HTTP ${statusCode}: ${respBody?.error || respBody?.message || 'Batch creation failed'}${details ? ` (${details})` : ''}`;
                            if (this.continueOnFail()) {
                                // Keep the batch details (batchId, jobs created so far) so the workflow can retry with the same batchId
                                results.push({ json: { ...respBody, error: message, statusCode }, pairedItem: { item: i } });
                                break;
                            }
                            throw new NodeOperationError(this.getNode(), message, { itemIndex: i });
                        }
                        continue;
                    }
                    const batchId = this.getNodeParameter('batchId', i, '') as string;
                    if (operation === 'get') {
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'GET', url: `/batches/${batchId}`, baseURL, json: true, headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp, pairedItem: { item: i } });
                        continue;
                    }
                    if (operation === 'cancel') {
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'POST', url: `/batches/${batchId}/cancel`, baseURL, json: true, headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp, pairedItem: { item: i } });
                        continue;
                    }
                }

                if (resource === 'font') {
                    if (operation === 'list') {
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'GET', url: '/fonts', baseURL, json: true, headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp, pairedItem: { item: i } });
                        continue;
                    }
                    if (operation === 'get' || operation === 'delete') {
                        const fontId = this.getNodeParameter('fontId', i, '') as string;
                        const method = operation === 'get' ? 'GET' : 'DELETE';
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method, url: `/fonts/${fontId}`, baseURL, json: true, headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp ?? { success: true }, pairedItem: { item: i } });
                        continue;
                    }
                    if (operation === 'upload') {
                        // Multipart/form-data upload using binary data from previous nodes
                        const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i) as string;
                        const familyName = this.getNodeParameter('familyName', i, '') as string;

                        const item = items[i];
                        if (!item.binary || !item.binary[binaryPropertyName]) {
                            throw new NodeOperationError(this.getNode(), `No binary data found under property '${binaryPropertyName}'`, { itemIndex: i });
                        }
                        const binaryData = item.binary[binaryPropertyName]!;

                        // Prepare form-data: field 'font' is the file; optional 'familyName'
                        const formData: any = {
                            font: {
                                value: await this.helpers.getBinaryDataBuffer(i, binaryPropertyName),
                                options: {
                                    filename: binaryData.fileName || 'font.ttf',
                                    contentType: binaryData.mimeType || 'application/octet-stream',
                                },
                            },
                        };
                        if (familyName) formData.familyName = familyName;

												try {
													const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
															method: 'POST',
															url: '/fonts',
															baseURL,
															formData,
															headers: { Accept: 'application/json' },
													} as any);
                                results.push({ json: typeof resp === 'string' ? { success: true, ...JSON.parse(resp) } : resp, pairedItem: { item: i } });
													continue;
												} catch (error) {
													throw new NodeOperationError(this.getNode(), error, { itemIndex: i });
												}
                    }
                }

                if (resource === 'team' && operation === 'get') {
                    const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                        method: 'GET', url: '/team', baseURL, json: true, headers: { Accept: 'application/json' },
                    });
                    results.push({ json: resp, pairedItem: { item: i } });
                    continue;
                }

                if (resource === 'secret') {
                    if (operation === 'list') {
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'GET', url: '/secrets', baseURL, json: true, headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp, pairedItem: { item: i } });
                        continue;
                    }
                    if (operation === 'create') {
                        const name = this.getNodeParameter('name', i) as string;
                        const value = this.getNodeParameter('value', i) as string;
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'PUT', url: '/secrets', baseURL, json: true, body: { name, value }, headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp ?? { success: true }, pairedItem: { item: i } });
                        continue;
                    }
                    if (operation === 'delete') {
                        const secretId = this.getNodeParameter('secretId', i, '') as string;
                        const resp = await this.helpers.httpRequestWithAuthentication.call(this, 'nexrenderApi', {
                            method: 'DELETE', url: `/secrets/${secretId}`, baseURL, json: true, headers: { Accept: 'application/json' },
                        });
                            results.push({ json: resp ?? { success: true }, pairedItem: { item: i } });
                        continue;
                    }
                }

                throw new NodeOperationError(this.getNode(), `Operation not implemented: ${resource}.${operation}`, { itemIndex: i });
            } catch (error) {
                const detail = getApiError(error);
                if (this.continueOnFail()) {
                    results.push({ json: detail, pairedItem: { item: i } });
                } else {
                    throw new NodeOperationError(this.getNode(), detail.error, { itemIndex: i });
                }
            }
        }

        return [results];
    }
}
