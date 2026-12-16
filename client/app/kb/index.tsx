/** Публичная База знаний Kinto: доступна без регистрации (/kb). */
import React from 'react';
import Head from 'expo-router/head';
import { KnowledgeBaseScreen } from '../../src/components/kb/KnowledgeBaseScreen';

export default function KnowledgeBaseRoute() {
  return (
    <>
      <Head>
        <title>База знаний Kinto</title>
        <meta
          name="description"
          content="Документация Kinto для пользователей и разработчиков: kMesh, Mini Apps, боты, клиентский API и то, как всё устроено."
        />
      </Head>
      <KnowledgeBaseScreen space="user" />
    </>
  );
}
