import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';

export function activate(context: vscode.ExtensionContext) {
    console.log('3-Tier Wizard for ai01 is now active!');

    // 1. 도메인 생성 퀵 픽 마법사
    const generateCommand = vscode.commands.registerCommand('3-tier-wizard.generateDomain', async () => {
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders) {
            vscode.window.showErrorMessage('워크스페이스가 열려있지 않습니다.');
            return;
        }
        const rootPath = workspaceFolders[0].uri.fsPath;

        // 1-1. Prisma 스키마 분석하여 모델 추천 목록 추출
        interface PrismaModelField {
            name: string;
            type: string;
            isId: boolean;
            isRequired: boolean;
        }
        interface PrismaModel {
            name: string;
            fields: PrismaModelField[];
            mappingName: string;
        }

        let prismaModels: PrismaModel[] = [];
        try {
            const schemaPaths = await vscode.workspace.findFiles('**/schema.prisma', '**/node_modules/**', 5);
            if (schemaPaths.length > 0) {
                const schemaContent = fs.readFileSync(schemaPaths[0].fsPath, 'utf8');
                
                const modelBlockRegex = /model\s+(\w+)\s*\{([^}]+)\}/g;
                let match;
                while ((match = modelBlockRegex.exec(schemaContent)) !== null) {
                    const modelName = match[1];
                    const body = match[2];
                    
                    const mapMatch = /@@map\("([^"]+)"\)/.exec(body);
                    const mappingName = mapMatch ? mapMatch[1] : modelName;

                    const fields: PrismaModelField[] = [];
                    const lines = body.split('\n');
                    for (const line of lines) {
                        const trimmed = line.trim();
                        if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('@@')) { continue; }
                        
                        const parts = trimmed.split(/\s+/);
                        if (parts.length >= 2) {
                            const fName = parts[0];
                            const fType = parts[1];
                            const isId = trimmed.includes('@id');
                            const isRequired = !fType.endsWith('?');
                            
                            if (/^[A-Z]/.test(fType) && !fType.startsWith('DateTime') && !fType.startsWith('Decimal') && !fType.startsWith('Boolean')) {
                                continue;
                            }

                            fields.push({
                                name: fName,
                                type: fType.replace('?', ''),
                                isId,
                                isRequired
                            });
                        }
                    }

                    prismaModels.push({
                        name: modelName,
                        fields,
                        mappingName
                    });
                }
            }
        } catch (e) {
            console.error('Prisma schema 파싱 중 오류:', e);
        }

        // 1-2. 비즈니스 그룹 선택 (sales, system, common 등)
        const groups = ['sales', 'system', 'common'];
        const selectedGroup = await vscode.window.showQuickPick(groups, {
            placeHolder: '이 도메인이 속할 비즈니스 그룹을 선택하세요 (예: sales, system)',
            title: '1단계: 비즈니스 그룹 선택'
        });

        if (!selectedGroup) { return; }

        // 1-3. 도메인 모델 선택
        let domainName = '';
        let matchedModel: PrismaModel | undefined;

        if (prismaModels.length > 0) {
            const selectOptions = prismaModels.map(m => m.name);
            const selected = await vscode.window.showQuickPick([...selectOptions, '$(pencil) 직접 입력하기...'], {
                placeHolder: 'Prisma 스키마 모델을 선택하거나 직접 입력하세요.',
                title: '2단계: 도메인 모델 선택'
            });

            if (!selected) { return; }

            if (selected === '$(pencil) 직접 입력하기...') {
                domainName = await askDomainNameInput();
            } else {
                domainName = selected;
                matchedModel = prismaModels.find(m => m.name === selected);
            }
        } else {
            domainName = await askDomainNameInput();
        }

        if (!domainName) {
            vscode.window.showWarningMessage('도메인 이름 입력이 취소되었습니다.');
            return;
        }

        const DomainSingular = domainName.charAt(0).toUpperCase() + domainName.slice(1);
        const domainSingular = domainName.toLowerCase();
        const prismaModelKey = domainName.charAt(0).toLowerCase() + domainName.slice(1);

        // 1-4. 파일 및 폴더 생성 로직 수행
        let createdCount = 0;
        let skippedCount = 0;

        let fieldsMappingHtml = '';
        let fieldsStateInit = '';
        let fieldsFormDataParsing = '';
        let idField = 'id';

        if (matchedModel) {
            const idModelField = matchedModel.fields.find(f => f.isId);
            if (idModelField) {
                idField = idModelField.name;
            }

            matchedModel.fields.forEach(f => {
                if (f.name === idField || f.name === 'regUserId' || f.name === 'regDate' || f.name === 'updUserId' || f.name === 'updDate') {
                    return;
                }

                fieldsMappingHtml += `            <FormInput\n              label="${f.name}"\n              name="${f.name}"\n              value={formData.${f.name} || ''}\n              onChange={(e) => setFormData({ ...formData, ${f.name}: e.target.value })}\n              required={${f.isRequired}}\n            />\n`;
                fieldsStateInit += `  ${f.name}: '',\n`;

                if (f.type === 'Int') {
                    fieldsFormDataParsing += `    ${f.name}: parseInt(formData.get("${f.name}") as string || '0', 10),\n`;
                } else if (f.type === 'Float' || f.type === 'Decimal') {
                    fieldsFormDataParsing += `    ${f.name}: parseFloat(formData.get("${f.name}") as string || '0'),\n`;
                } else if (f.type === 'Boolean') {
                    fieldsFormDataParsing += `    ${f.name}: formData.get("${f.name}") === 'true',\n`;
                } else if (f.type === 'DateTime') {
                    fieldsFormDataParsing += `    ${f.name}: formData.get("${f.name}") ? new Date(formData.get("${f.name}") as string) : new Date(),\n`;
                } else {
                    fieldsFormDataParsing += `    ${f.name}: formData.get("${f.name}") as string,\n`;
                }
            });
        } else {
            fieldsMappingHtml = `            <FormInput\n              label="Name"\n              name="name"\n              value={formData.name || ''}\n              onChange={(e) => setFormData({ ...formData, name: e.target.value })}\n              required\n            />\n`;
            fieldsStateInit = `  name: '',\n`;
            fieldsFormDataParsing = `    name: formData.get("name") as string,\n`;
        }

        const templateMode = await vscode.window.showQuickPick([
            '1. 완성형 코드 생성 (즉시 작동)',
            '2. 학습형 코드 생성 (빈 틀 + 주석 예제)'
        ], {
            placeHolder: '템플릿 생성 방식을 선택하세요.',
            title: '3단계: 템플릿 모드 선택'
        });

        if (!templateMode) { return; }
        const isLearningMode = templateMode.startsWith('2');

        let dataContent = '';
        let buzContent = '';
        let actionsContent = '';

        const checklist = `/*\n * [✅ 초보자를 위한 다음 작업 체크리스트]\n * [ ] 1. prisma/schema.prisma 파일에 ${DomainSingular} 모델이 정의되어 있는지 확인하세요.\n * [ ] 2. 아직 DB에 테이블이 없다면 터미널에서 \`npx prisma db push\`를 실행하여 테이블을 생성하세요.\n * [ ] 3. 화면 UI 파일(*Content.tsx)로 이동하여 화면에 보여줄 테이블 컬럼과 검색 필드를 실제 데이터에 맞게 수정하세요.\n */\n\n`;

        const pedagogicalData = `/**\n * [초보 개발자를 위한 친절한 주석 (Pedagogical Standard)]\n * a. 개념적 설명: 이 파일은 Prisma ORM을 사용하여 데이터베이스와 직접 소통(CRUD)하는 역할만 수행합니다.\n * b. 처리 순서: 1) 데이터 수신 -> 2) DB 쿼리 실행 -> 3) 순수 데이터셋 반환\n * c. 구현 이유: 비즈니스 로직과 DB 쿼리를 분리하여 유지보수성을 높이기 위함입니다.\n * d. 주의사항: 이곳에는 유효성 검사 등 비즈니스 로직을 작성하지 마세요.\n */\n\n` + checklist;
        const pedagogicalBuz = `/**\n * [초보 개발자를 위한 친절한 주석 (Pedagogical Standard)]\n * a. 개념적 설명: 데이터 유효성을 검증하고 가공하며 핵심 비즈니스 규칙을 담당하는 레이어입니다.\n * b. 처리 순서: 1) 파라미터 검증 -> 2) 비즈니스 처리 -> 3) DB 함수 호출 및 감사 로그(Audit) 기록\n * c. 구현 이유: UI와 DB를 분리하여 중간에서 로직을 안전하게 통제하기 위함입니다.\n * d. 주의사항: 에러 발생 시 ErrorLogger를 통해 무조건 로그를 남겨야 합니다.\n *\n * 💡 [꿀팁: DB가 아직 없을 때 UI부터 테스트하고 싶다면?]\n * Data 레이어 함수를 호출하는 대신, return [{ id: 'test1', title: '테스트 더미 데이터' }] 처럼 더미 데이터를 반환하여 화면을 먼저 그려보세요!\n */\n\n`;
        const pedagogicalActions = `/**\n * [초보 개발자를 위한 친절한 주석 (Pedagogical Standard)]\n * a. 개념적 설명: Next.js Server Actions로 클라이언트(화면)와 서버 로직을 이어줍니다.\n * b. 처리 순서: 1) 클라이언트 요청 수신 -> 2) Business 함수 실행 -> 3) 캐시 갱신(revalidatePath)\n * c. 구현 이유: API 엔드포인트를 따로 만들지 않고 함수 형태로 서버 로직을 바로 쓰기 위함입니다.\n * d. 주의사항: 데이터 변경(등록/수정/삭제) 후에는 반드시 revalidatePath를 호출해야 화면이 새로고침됩니다.\n */\n\n`;

        if (isLearningMode) {
            dataContent = `import { prisma } from "@/lib/prisma"\nimport { ${DomainSingular}, Prisma } from "@prisma/client"\n\n// TODO: 아래 주석 처리된 예제 코드를 참고하여 실제 로직을 작성하세요.\n\nexport async function find${DomainSingular}List(): Promise<${DomainSingular}[]> {\n  return []\n}\n\nexport async function find${DomainSingular}ById(${idField}: string): Promise<${DomainSingular} | null> {\n  return null\n}\n\nexport async function create${DomainSingular}Raw(data: Prisma.${DomainSingular}CreateInput): Promise<any> {\n  return null\n}\n\nexport async function update${DomainSingular}Raw(${idField}: string, data: Prisma.${DomainSingular}UpdateInput): Promise<any> {\n  return null\n}\n\nexport async function delete${DomainSingular}Raw(${idField}: string): Promise<any> {\n  return null\n}\n\n/* ===========================================================================\n * [실제 작동하는 CRUD 예제 코드 - 주석을 풀고 바로 사용해보세요!]\n * ---------------------------------------------------------------------------\n * // 1. 목록 조회\n * export async function find${DomainSingular}List(): Promise<${DomainSingular}[]> {\n *   return await prisma.${prismaModelKey}.findMany({ orderBy: { regDate: 'desc' } })\n * }\n *\n * // 2. 단일 조회\n * export async function find${DomainSingular}ById(${idField}: string): Promise<${DomainSingular} | null> {\n *   return await prisma.${prismaModelKey}.findUnique({ where: { ${idField} } })\n * }\n *\n * // 3. 생성\n * export async function create${DomainSingular}Raw(data: Prisma.${DomainSingular}CreateInput): Promise<${DomainSingular}> {\n *   return await prisma.${prismaModelKey}.create({ data })\n * }\n *\n * // 4. 수정\n * export async function update${DomainSingular}Raw(${idField}: string, data: Prisma.${DomainSingular}UpdateInput): Promise<${DomainSingular}> {\n *   return await prisma.${prismaModelKey}.update({ where: { ${idField} }, data })\n * }\n *\n * // 5. 삭제\n * export async function delete${DomainSingular}Raw(${idField}: string): Promise<${DomainSingular}> {\n *   return await prisma.${prismaModelKey}.delete({ where: { ${idField} } })\n * }\n * =========================================================================== */\n`;

            buzContent = `import * as Data from "../Data/Data_${DomainSingular}"\nimport { logChange } from "@/lib/system/common/Business/Buz_Audit"\nimport { ErrorLogger } from "@/lib/system/common/Business/ErrorLogger"\n\nexport async function getAll${DomainSingular}() {\n  return await Data.find${DomainSingular}List()\n}\n\nexport async function register${DomainSingular}(formData: FormData, userId: string) {\n  return null\n}\n\nexport async function modify${DomainSingular}(${idField}: string, formData: FormData, userId: string) {\n  return null\n}\n\nexport async function remove${DomainSingular}(${idField}: string, userId: string) {\n  return null\n}\n\n/* ===========================================================================\n * [실제 작동하는 비즈니스/감사로그 예제 코드]\n * ---------------------------------------------------------------------------\n * export async function register${DomainSingular}(formData: FormData, userId: string) {\n *   try {\n *     const data = {\n *       // 필드 매핑 로직\n *       regUserId: userId,\n *       updUserId: userId\n *     }\n *     const result = await Data.create${DomainSingular}Raw(data as any)\n *     await logChange("${matchedModel?.mappingName || DomainSingular.toUpperCase()}", result.${idField}, "INSERT", null, result, userId)\n *     return result\n *   } catch (error) {\n *     ErrorLogger.log(error);\n *     throw new Error("등록 중 오류가 발생했습니다.");\n *   }\n * }\n * =========================================================================== */\n`;

            actionsContent = `'use server'\n\nimport { revalidatePath } from "next/cache"\nimport * as Buz from "@/lib/system/${selectedGroup}/Business/Buz_${DomainSingular}"\n\nexport async function get${DomainSingular}List() {\n  return await Buz.getAll${DomainSingular}()\n}\n\nexport async function add${DomainSingular}(formData: FormData, userId: string = "ADMIN") {\n  return null\n}\n\nexport async function update${DomainSingular}(${idField}: string, formData: FormData, userId: string = "ADMIN") {\n  return null\n}\n\nexport async function delete${DomainSingular}(${idField}: string, userId: string = "ADMIN") {\n  return null\n}\n\n/* ===========================================================================\n * [실제 작동하는 서버 액션 예제 코드]\n * ---------------------------------------------------------------------------\n * export async function add${DomainSingular}(formData: FormData, userId: string = "ADMIN") {\n *   const result = await Buz.register${DomainSingular}(formData, userId)\n *   revalidatePath("/${selectedGroup === 'system' ? 'system/' : ''}${domainSingular}")\n *   return result\n * }\n * =========================================================================== */\n`;

        } else {
            dataContent = `import { prisma } from "@/lib/prisma"\nimport { ${DomainSingular}, Prisma } from "@prisma/client"\n\nexport async function find${DomainSingular}List(): Promise<${DomainSingular}[]> {\n  return await prisma.${prismaModelKey}.findMany({ orderBy: { regDate: 'desc' } })\n}\n\nexport async function find${DomainSingular}ById(${idField}: string): Promise<${DomainSingular} | null> {\n  return await prisma.${prismaModelKey}.findUnique({ where: { ${idField} } })\n}\n\nexport async function create${DomainSingular}Raw(data: Prisma.${DomainSingular}CreateInput): Promise<${DomainSingular}> {\n  return await prisma.${prismaModelKey}.create({ data })\n}\n\nexport async function update${DomainSingular}Raw(${idField}: string, data: Prisma.${DomainSingular}UpdateInput): Promise<${DomainSingular}> {\n  return await prisma.${prismaModelKey}.update({ where: { ${idField} }, data })\n}\n\nexport async function delete${DomainSingular}Raw(${idField}: string): Promise<${DomainSingular}> {\n  return await prisma.${prismaModelKey}.delete({ where: { ${idField} } })\n}\n`;

            buzContent = `import * as Data from "../Data/Data_${DomainSingular}"\nimport { logChange } from "@/lib/system/common/Business/Buz_Audit"\nimport { ErrorLogger } from "@/lib/system/common/Business/ErrorLogger"\n\nexport async function getAll${DomainSingular}() {\n  return await Data.find${DomainSingular}List()\n}\n\nexport async function register${DomainSingular}(formData: FormData, userId: string) {\n  try {\n    const data = {\n${fieldsFormDataParsing}      regUserId: userId,\n      updUserId: userId\n    }\n    const result = await Data.create${DomainSingular}Raw(data as any)\n    await logChange("${matchedModel?.mappingName || DomainSingular.toUpperCase()}", result.${idField}, "INSERT", null, result, userId)\n    return result\n  } catch (error) {\n    ErrorLogger.log(error);\n    throw new Error("등록 중 오류가 발생했습니다.");\n  }\n}\n\nexport async function modify${DomainSingular}(${idField}: string, formData: FormData, userId: string) {\n  try {\n    const beforeData = await Data.find${DomainSingular}ById(${idField})\n    if (!beforeData) throw new Error("수정할 데이터를 찾을 수 없습니다.")\n    const data = {\n${fieldsFormDataParsing}      updUserId: userId,\n      updDate: new Date()\n    }\n    const result = await Data.update${DomainSingular}Raw(${idField}, data as any)\n    await logChange("${matchedModel?.mappingName || DomainSingular.toUpperCase()}", ${idField}, "UPDATE", beforeData, result, userId)\n    return result\n  } catch (error) {\n    ErrorLogger.log(error);\n    throw new Error("수정 중 오류가 발생했습니다.");\n  }\n}\n\nexport async function remove${DomainSingular}(${idField}: string, userId: string) {\n  try {\n    const beforeData = await Data.find${DomainSingular}ById(${idField})\n    if (!beforeData) throw new Error("삭제할 데이터를 찾을 수 없습니다.")\n    const result = await Data.delete${DomainSingular}Raw(${idField})\n    await logChange("${matchedModel?.mappingName || DomainSingular.toUpperCase()}", ${idField}, "DELETE", beforeData, null, userId)\n    return result\n  } catch (error) {\n    ErrorLogger.log(error);\n    throw new Error("삭제 중 오류가 발생했습니다.");\n  }\n}\n`;

            actionsContent = `'use server'\n\nimport { revalidatePath } from "next/cache"\nimport * as Buz from "@/lib/system/${selectedGroup}/Business/Buz_${DomainSingular}"\n\nexport async function get${DomainSingular}List() {\n  return await Buz.getAll${DomainSingular}()\n}\n\nexport async function add${DomainSingular}(formData: FormData, userId: string = "ADMIN") {\n  const result = await Buz.register${DomainSingular}(formData, userId)\n  revalidatePath("/${selectedGroup === 'system' ? 'system/' : ''}${domainSingular}")\n  return result\n}\n\nexport async function update${DomainSingular}(${idField}: string, formData: FormData, userId: string = "ADMIN") {\n  const result = await Buz.modify${DomainSingular}(${idField}, formData, userId)\n  revalidatePath("/${selectedGroup === 'system' ? 'system/' : ''}${domainSingular}")\n  return result\n}\n\nexport async function delete${DomainSingular}(${idField}: string, userId: string = "ADMIN") {\n  const result = await Buz.remove${DomainSingular}(${idField}, userId)\n  revalidatePath("/${selectedGroup === 'system' ? 'system/' : ''}${domainSingular}")\n  return result\n}\n`;
        }

        dataContent = pedagogicalData + dataContent;
        buzContent = pedagogicalBuz + buzContent;
        actionsContent = pedagogicalActions + actionsContent;

        const templates = {
            // 1. Data Layer
            dataLayer: {
                dir: path.join(rootPath, 'src', 'lib', 'system', selectedGroup, 'Data'),
                file: `Data_${DomainSingular}.ts`,
                content: dataContent
            },
            // 2. Business Layer
            businessLayer: {
                dir: path.join(rootPath, 'src', 'lib', 'system', selectedGroup, 'Business'),
                file: `Buz_${DomainSingular}.ts`,
                content: buzContent
            },
            // 3. Server Actions
            actions: {
                dir: path.join(rootPath, 'src', 'app', selectedGroup === 'system' ? 'system' : selectedGroup, domainSingular),
                file: 'actions.ts',
                content: actionsContent
            },
            // 4. Search Panel (Rule 4.5 반영)
            searchPanel: {
                dir: path.join(rootPath, 'src', 'components', selectedGroup, domainSingular),
                file: `${DomainSingular}SearchPanel.tsx`,
                content: `'use client';\n\nimport React from 'react';\n\ninterface ${DomainSingular}SearchPanelProps {\n  onSearch?: (params: any) => void;\n}\n\nexport function ${DomainSingular}SearchPanel({ onSearch }: ${DomainSingular}SearchPanelProps) {\n  return (\n    <div className="col-span-3 bg-white p-4 rounded-2xl shadow-sm ring-1 ring-emerald-200">\n      <h3 className="font-bold text-emerald-950 mb-4">검색 필터</h3>\n      {/* TODO: 검색 조건 폼 요소들을 추가하세요 */}\n      <div className="text-sm text-slate-500 mb-4">검색 조건 영역입니다.</div>\n      <div className="flex justify-end">\n        <button onClick={() => onSearch && onSearch({})} className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-sm transition-colors">\n          검색\n        </button>\n      </div>\n    </div>\n  );\n}\n`
            },
            // 5. UI Page
            page: {
                dir: path.join(rootPath, 'src', 'app', selectedGroup === 'system' ? 'system' : selectedGroup, domainSingular),
                file: 'page.tsx',
                content: `import React from 'react';\nimport { get${DomainSingular}List } from './actions';\nimport { ${DomainSingular}Content } from '@/components/${selectedGroup}/${domainSingular}/${DomainSingular}Content';\n\nexport default async function ${DomainSingular}Page() {\n  const list = await get${DomainSingular}List();\n\n  return (\n    <div className="p-6 bg-emerald-50/20 min-h-screen">\n      <${DomainSingular}Content initialData={list} />\n    </div>\n  );\n}\n`
            },
            // 6. UI Client Content
            component: {
                dir: path.join(rootPath, 'src', 'components', selectedGroup, domainSingular),
                file: `${DomainSingular}Content.tsx`,
                content: `'use client';\n\nimport React, { useState, useTransition } from 'react';\nimport { FormInput } from '@/components/common/FormInput';\nimport { PageHeader } from '@/components/common/PageHeader';\nimport { add${DomainSingular}, update${DomainSingular}, delete${DomainSingular} } from '@/app/${selectedGroup === 'system' ? 'system/' : ''}${domainSingular}/actions';\nimport { ${DomainSingular}SearchPanel } from './${DomainSingular}SearchPanel';\n\ninterface ${DomainSingular}ContentProps {\n  initialData: any[];\n}\n\nexport function ${DomainSingular}Content({ initialData }: ${DomainSingular}ContentProps) {\n  const [dataList, setDataList] = useState(initialData);\n  const [selectedItem, setSelectedItem] = useState<any | null>(null);\n  const [isPending, startTransition] = useTransition();\n  const [formData, setFormData] = useState<any>({\n${fieldsStateInit}  });\n\n  const handleSelect = (item: any) => {\n    setSelectedItem(item);\n    setFormData(item);\n  };\n\n  const handleNew = () => {\n    setSelectedItem(null);\n    setFormData({\n${fieldsStateInit}    });\n  };\n\n  const handleSave = async (e: React.FormEvent) => {\n    e.preventDefault();\n    const fd = new FormData();\n    Object.keys(formData).forEach(key => {\n      fd.append(key, String(formData[key]));\n    });\n\n    startTransition(async () => {\n      try {\n        if (selectedItem) {\n          await update${DomainSingular}(selectedItem.${idField}, fd);\n        } else {\n          await add${DomainSingular}(fd);\n        }\n        window.location.reload();\n      } catch (err: any) {\n        alert(err.message || "오류가 발생했습니다.");\n      }\n    });\n  };\n\n  const handleDelete = async () => {\n    if (!selectedItem || !confirm("정말 삭제하시겠습니까?")) return;\n    startTransition(async () => {\n      try {\n        await delete${DomainSingular}(selectedItem.${idField});\n        window.location.reload();\n      } catch (err: any) {\n        alert(err.message || "오류가 발생했습니다.");\n      }\n    });\n  };\n\n  return (\n    <div className="space-y-6">\n      <PageHeader title="${DomainSingular} 마스터 관리" />\n\n      <div className="grid grid-cols-12 gap-6">\n        <${DomainSingular}SearchPanel onSearch={() => {}} />\n\n        {/* 리스트 패널 (5 cols) */}\n        <div className="col-span-5 bg-white p-4 rounded-2xl shadow-sm ring-1 ring-emerald-200 flex flex-col h-[70vh]">\n          <div className="flex justify-between items-center mb-4">\n            <h3 className="font-bold text-emerald-950">목록 ({dataList.length}건)</h3>\n            <button\n              onClick={handleNew}\n              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-sm font-semibold transition-colors"\n            >\n              신규 등록\n            </button>\n          </div>\n          <div className="overflow-y-auto flex-1 border border-slate-100 rounded-xl divide-y divide-slate-100">\n            {dataList.map((item, idx) => (\n              <div\n                key={item.${idField} || idx}\n                onClick={() => handleSelect(item)}\n                className={\`p-4 cursor-pointer transition-colors hover:bg-emerald-50/30 \${\n                  selectedItem?.${idField} === item.${idField} ? 'bg-emerald-50 border-l-4 border-l-emerald-600' : ''\n                }\`}\n              >\n                <p className="font-semibold text-slate-800">{item.name || item.sku || item.${idField}}</p>\n              </div>\n            ))}\n          </div>\n        </div>\n\n        {/* 상세/입력 패널 (4 cols) */}\n        <div className="col-span-4 bg-white p-4 rounded-2xl shadow-sm ring-1 ring-emerald-200">\n          <h3 className="font-bold text-emerald-950 mb-4">\n            {selectedItem ? '상세 정보 및 수정' : '신규 데이터 입력'}\n          </h3>\n          <form onSubmit={handleSave} className="space-y-4">\n${fieldsMappingHtml}\n            <div className="flex justify-end gap-3 pt-4 border-t border-slate-100">\n              {selectedItem && (\n                <button\n                  type="button"\n                  disabled={isPending}\n                  onClick={handleDelete}\n                  className="px-4 py-2 text-sm font-bold text-red-600 hover:bg-red-50 rounded-lg transition-all disabled:opacity-50"\n                >\n                  삭제\n                </button>\n              )}\n              <button\n                type="submit"\n                disabled={isPending}\n                className="px-5 py-2 text-sm font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg transition-all disabled:opacity-50"\n              >\n                {isPending ? '저장 중...' : '저장'}\n              </button>\n            </div>\n          </form>\n        </div>\n      </div>\n    </div>\n  );\n}\n`
            }
        };

        for (const [key, item] of Object.entries(templates)) {
            if (!fs.existsSync(item.dir)) {
                fs.mkdirSync(item.dir, { recursive: true });
            }

            const filePath = path.join(item.dir, item.file);

            if (fs.existsSync(filePath)) {
                const choice = await vscode.window.showWarningMessage(
                    `이미 파일이 존재합니다: ${item.file}. 어떻게 할까요?`,
                    '덮어쓰기', '건너뛰기'
                );

                if (choice !== '덮어쓰기') {
                    skippedCount++;
                    continue;
                }
            }

            fs.writeFileSync(filePath, item.content, 'utf8');
            createdCount++;
        }

        vscode.window.showInformationMessage(`3-Tier 파일 생성 완료! (생성: ${createdCount}개, 건너뜀: ${skippedCount}개)`);
    });

    // 2. 도메인 일괄 이름 변경 리팩토링 기능 (Rename)
    const renameCommand = vscode.commands.registerCommand('3-tier-wizard.renameDomain', async () => {
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders) {
            vscode.window.showErrorMessage('워크스페이스가 열려있지 않습니다.');
            return;
        }
        const rootPath = workspaceFolders[0].uri.fsPath;

        const oldName = await vscode.window.showInputBox({
            prompt: '변경할 기존 도메인 이름을 단수형/소문자로 입력하세요 (예: part)',
            placeHolder: 'part'
        });

        if (!oldName) { return; }

        const newName = await vscode.window.showInputBox({
            prompt: '새로운 도메인 이름을 단수형/소문자로 입력하세요 (예: item)',
            placeHolder: 'item'
        });

        if (!newName) { return; }

        const oldUpper = oldName.charAt(0).toUpperCase() + oldName.slice(1);
        const newUpper = newName.charAt(0).toUpperCase() + newName.slice(1);

        const foldersToSearch = [
            path.join('src', 'lib', 'system'),
            path.join('src', 'app'),
            path.join('src', 'components')
        ];
        let refactoredFilesCount = 0;

        for (const relativeFolder of foldersToSearch) {
            const folderPath = path.join(rootPath, relativeFolder);
            if (!fs.existsSync(folderPath)) { continue; }

            const processDirectory = (dir: string) => {
                const files = fs.readdirSync(dir);
                for (const file of files) {
                    const fullPath = path.join(dir, file);
                    const stat = fs.statSync(fullPath);

                    if (stat.isDirectory()) {
                        processDirectory(fullPath);
                        
                        if (file === oldName) {
                            const newDirPath = path.join(dir, newName);
                            fs.renameSync(fullPath, newDirPath);
                        }
                    } else {
                        let targetFilePath = fullPath;
                        
                        const lowerOldPattern = oldName;
                        const upperOldPattern = oldUpper;

                        if (file.includes(lowerOldPattern) || file.includes(upperOldPattern)) {
                            const newFileName = file
                                .replace(new RegExp(upperOldPattern, 'g'), newUpper)
                                .replace(new RegExp(lowerOldPattern, 'g'), newName);
                            
                            const newFilePath = path.join(dir, newFileName);
                            fs.renameSync(fullPath, newFilePath);
                            targetFilePath = newFilePath;
                        }

                        try {
                            let content = fs.readFileSync(targetFilePath, 'utf8');
                            let updated = false;

                            if (content.includes(oldName) || content.includes(oldUpper)) {
                                content = content
                                    .replace(new RegExp(oldUpper, 'g'), newUpper)
                                    .replace(new RegExp(oldName, 'g'), newName);
                                updated = true;
                            }

                            if (updated) {
                                fs.writeFileSync(targetFilePath, content, 'utf8');
                                refactoredFilesCount++;
                            }
                        } catch (e) {
                            console.error(`파일 수정 에러: ${targetFilePath}`, e);
                        }
                    }
                }
            };

            processDirectory(folderPath);
        }

        vscode.window.showInformationMessage(`도메인 이름 변경 리팩토링이 완료되었습니다. (총 ${refactoredFilesCount}개 파일 치환 완료)`);
    });

    context.subscriptions.push(generateCommand);
    context.subscriptions.push(renameCommand);
}

async function askDomainNameInput(): Promise<string> {
    const input = await vscode.window.showInputBox({
        prompt: '도메인 이름을 단수형으로 입력하세요 (예: Product, User, Board)',
        placeHolder: 'Product',
        validateInput: (text) => {
            if (!text || text.trim().length === 0) {
                return '도메인 이름은 비어있을 수 없습니다.';
            }
            if (!/^[a-zA-Z]+$/.test(text)) {
                return '영문 알파벳만 사용할 수 있습니다.';
            }
            return null;
        }
    });
    return input ? input.trim() : '';
}

export function deactivate() {}
