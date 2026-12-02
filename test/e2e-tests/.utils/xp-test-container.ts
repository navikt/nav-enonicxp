import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

let container: StartedTestContainer;

export const startXpTestContainer = async (withLogs?: boolean) => {
    if (container) {
        return container;
    }

    console.log('Starting XP test container...');

    container = await new GenericContainer('navno_tests')
        .withReuse()
        .withExposedPorts(8080)
        .withWaitStrategy(Wait.forLogMessage(/.*Finished creating test projects.*/, 1))
        .withStartupTimeout(120000)
        .start();

    const logs = await container.logs();

    const containerLogger = (chunk: any) => {
        console.log(`[XP test container] ${chunk.toString()}`);
    };

    if (withLogs) {
        logs.on('data', containerLogger);
    }

    console.log('Installing navno...');

    // Every test suite calls this on the same reused container, so navno is only deployed once
    const installNavno = container
        .exec([
            'sh',
            '-c',
            'test -e /enonic-xp/home/deploy/navno.jar || mv /enonic-xp/home/navno.jar /enonic-xp/home/deploy/',
        ])
        .then((result) => {
            console.log(`Install navno result: ${result.output}`);

            if (result.exitCode !== 0) {
                throw Error(`Failed to install navno - exit code ${result.exitCode}`);
            }
        });

    const finishRunningMain = waitForContainerLogEntry('Finished running main', 120000);
    const finishGeneratingTestData = waitForContainerLogEntry(
        'Finished generating test data',
        120000
    );

    await Promise.all([installNavno, finishRunningMain, finishGeneratingTestData]);

    console.log('XP container is ready!');

    logs.off('data', containerLogger);

    return container;
};

const waitForContainerLogEntry = async (msg: string, timeoutMs: number) => {
    const logs = await container.logs();

    return new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
            console.error(`Timed out after ${timeoutMs} ms waiting for log entry "${msg}"`);
            reject();
        }, timeoutMs);

        const logWatcher = (chunk: any) => {
            const logMsg = chunk.toString();
            if (logMsg.includes(msg)) {
                console.log(`Log entry ${msg} found in ${logMsg}!`);
                clearTimeout(timeout);
                logs.off('data', logWatcher);
                resolve();
            }
        };

        logs.on('data', logWatcher);
    });
};

export const stopXpTestContainer = () => {
    return container.stop();
};

export const buildXpUrl = (path: string) => {
    const port = container.getMappedPort(8080);
    return `http://localhost:${port}/${path.replace(/^\//, '')}`;
};

export type ServiceResponse<ResponseType = any> = {
    status: number;
    body: ResponseType;
};

const getBody = async (response: Response) => {
    if (response.headers.get('content-type')?.includes('application/json')) {
        return response.json();
    }

    return response.text();
};

export const buildServiceFetcher = <ResponseType = any>(serviceName: string) => {
    return async ({
        headers = {},
        params = {},
        withSecret,
    }: {
        headers?: Record<string, string>;
        params?: Record<string, string>;
        withSecret?: boolean;
    }): Promise<ServiceResponse<ResponseType>> => {
        const paramsStr = new URLSearchParams(params).toString();
        const url = buildXpUrl(
            `/_/service/no.nav.navno/${serviceName}${paramsStr ? `?${paramsStr}` : ''}`
        );

        const response = await fetch(url, {
            headers: withSecret ? { ...headers, secret: app.config.serviceSecret } : headers,
        });

        return {
            status: response.status,
            body: await getBody(response),
        };
    };
};
