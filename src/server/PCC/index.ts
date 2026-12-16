import { Agent } from 'https';

import fetch from 'node-fetch';
import { stringifyUrl } from 'query-string';

import type { RequestInit } from 'node-fetch';
import type { StringifiableRecord} from 'query-string';
import type { Course, RegistrarCourse, RegistrarSchedule, RegistrarSemester, RequestOptions, Schedule } from './types';

import { SCHOOLS } from '@src/constants/schools';

const getSchool = (school: string) => SCHOOLS[school] || school;

const httpsAgent = new Agent({
    rejectUnauthorized: false,
});

// Public Course Catalog
class PCC {
    private HOST: string;
    private LIMIT = 10;

    constructor(host: string) {
        this.HOST = host;
    }

    private serialise(data: StringifiableRecord) {
        const result = [];
        for (const x in data) {
            result.push(`${encodeURIComponent(x)}=${encodeURIComponent(String(data[x]))}`);
        }
        return result.join('&');
    }

    private async request<T = unknown>({ method, params }: RequestOptions) {
        const requestOptions: RequestInit = params ? {
            method: 'POST',
            body: this.serialise({
                ...params,
                method,
            }),
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded'
            }
        } : {
            method: 'GET',
        };

        const url = params ? this.HOST : stringifyUrl({
            url: this.HOST,
            query: {
                method,
            },
        });

        const response = await fetch(url, {
            ...requestOptions,
            agent: httpsAgent,
        });

        return response.json() as unknown as T;
    }

    private mergeSchedules(schedules: Schedule[]) {
        return Object.values(schedules.reduce<Record<string, Schedule>>((dict, schedule) => {
            const exists = dict[schedule.st];
            if (exists) {
                exists.days += schedule.days;
                if (!exists.room.includes(schedule.room)) {
                    exists.room += ` / ${schedule.room}`;
                }
                dict[schedule.st] = exists;
            } else {
                dict[schedule.st] = schedule;
            }
            return dict;
        }, {}));
    }

    public async getSemesters() {
        const semesters: RegistrarSemester[] = await this.request({ method: 'getSemesters' });

        const options = semesters.map(({ ID, NAME }) => ({ label: NAME, value: ID }));

        // The registrar publishes the next term's sections before it adds the term
        // to this list, so probe the ID right after the newest one.
        const next = await this.probeNextSemester(options[0]);

        return next ? [next, ...options] : options;
    }

    private async probeNextSemester(latest?: { label: string, value: string }) {
        const match = latest?.label.match(/^(Spring|Summer|Fall) (\d{4})$/);

        if (!latest || !match) return null;

        const [, season, year] = match;
        const nextLabel = {
            Spring: `Summer ${year}`,
            Summer: `Fall ${year}`,
            Fall: `Spring ${Number(year) + 1}`,
        }[season as 'Spring' | 'Summer' | 'Fall'];
        const nextId = String(Number(latest.value) + 1);

        try {
            const { items } = await this.search('', nextId, '1');
            const hasSections = items.length > 0 && (await this.getSchedules(items[0].id, nextId)).length > 0;

            return hasSections ? { label: nextLabel, value: nextId } : null;
        } catch {
            return null;
        }
    }

    public async search(query: string, term: string, level = '-1', page = 1): Promise<{ items: Course[], cursor?: number }> {
        const result = await this.request<{ data: RegistrarCourse[], total: string }>({
            method: 'getSearchData',
            params: {
                'searchParams[formSimple]': 'false',
                'searchParams[limit]': this.LIMIT,
                'searchParams[page]': page,
                'searchParams[start]': 0,
                'searchParams[quickSearch]': query,
                'searchParams[sortField]': -1,
                'searchParams[sortDescending]': -1,
                'searchParams[semester]': term,
                'searchParams[schools]': '',
                'searchParams[departments]': '',
                'searchParams[levels][]': level,
                'searchParams[subjects]': '',
                'searchParams[instructors]': '',
                'searchParams[breadths]': '',
                'searchParams[abbrNum]': '',
                'searchParams[credit]': '',
            }
        });

        

        const items = result.data.filter(({ SCHOOL }) => getSchool(SCHOOL) !== 'SST').map(({
            COURSEID,
            ABBR,
            ANTIREQ,
            COREQ,
            PREREQ,
            ACADEMICLEVEL,
            SCHOOL,
            SHORTDESC,
            DEPARTMENT,
            TITLE,
            CRECTS,
            LASTTAUGHT,
        }) => ({
            id: COURSEID,
            abbr: ABBR,
            preReq: PREREQ,
            antiReq: ANTIREQ,
            coReq: COREQ,
            academicLevel: ACADEMICLEVEL,
            school: getSchool(SCHOOL),
            description: SHORTDESC,
            department: DEPARTMENT,
            title: TITLE,
            credits: CRECTS,
            lastTaught: LASTTAUGHT,
        }));

        const hasNextPage = parseInt(result.total, 10) > page * this.LIMIT;

        return {
            items,
            ...(hasNextPage ? { cursor: page + 1 } : {}),
        };
    }

    public async getCourse(id: string): Promise<Course> {
        return this.request<RegistrarCourse>({
            method: 'getCourseDescription',
            params: {
                courseid: id,
            }
        }).then(({
            COURSEID,
            ABBR,
            ANTIREQ,
            COREQ,
            PREREQ,
            ACADEMICLEVEL,
            SCHOOL,
            SHORTDESC,
            DEPARTMENT,
            TITLE,
            CRECTS,
            LASTTAUGHT,
        }) => ({
            id: COURSEID,
            abbr: ABBR,
            preReq: PREREQ,
            antiReq: ANTIREQ,
            coReq: COREQ,
            academicLevel: ACADEMICLEVEL,
            school: getSchool(SCHOOL),
            description: SHORTDESC,
            department: DEPARTMENT,
            title: TITLE,
            credits: CRECTS,
            lastTaught: LASTTAUGHT,
        }));
    };

    public async getSchedules(id: string, term: string): Promise<Schedule[]> {
        const schedules = await this.request<RegistrarSchedule[]>({
            method: 'getSchedule',
            params: {
                termId: term,
                courseId: id,
            }
        });

        return this.mergeSchedules(schedules.map((schedule) => {
            const { CAPACITY, DAYS, ENR, FACULTY, FINALEXAM, INSTANCEID, ROOM, ST, TIMES } = schedule;
            return {
                capacity: CAPACITY,
                days: DAYS,
                enr: ENR,
                faculty: FACULTY.replaceAll('<br>', '; '),
                finalExam: FINALEXAM,
                id: INSTANCEID,
                room: ROOM,
                st: ST,
                times: TIMES,
            };
        }));
    }

    public async getSchedulesForIds(ids: string[], term: string) {
        const schedules = await Promise.all(
            ids.map<Promise<[string, Schedule[]]>>(async (id) => [id, await this.getSchedules(id, term)])
        );

        return schedules.reduce<Record<string, Schedule[]>>((dict, [id, schedules]) => {
            dict[id] = schedules;
            return dict;
        }, {});
    }
}

const pcc = new PCC('https://registrar.nu.edu.kz/my-registrar/public-course-catalog/json');

export default pcc;
